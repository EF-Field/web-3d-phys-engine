import { Physics } from '@physics';
import { planFeet } from '@animation/ik/footPlant';
import { solveTwoBone } from '@animation/ik/twoBone';
import { HUMAN_BONES } from '@animation/humanoid/humanoid';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { mat3, mat4, quat, vec3 } from 'gl-matrix';
import { CharacterMovementComponent } from '../../components/movement/CharacterMovementComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { FootIKComponent } from '../../components/rendering/FootIKComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';
import { CollisionWorldSystem } from '../physics/CollisionWorldSystem';
import { resolveGLTFModel } from './skeletonModel';

// The glTF nodes of a humanoid's legs, left then right, and every node's parent
interface Legs {
  hips: number;
  upper: [number, number];
  lower: [number, number];
  foot: [number, number];
  parents: Int32Array;
}

// Shares of the leg's length: how far the pelvis may drop and a foot rise, and how far above the
// standing level the ground under a foot is looked for
const MAX_DROP = 0.4;
const MAX_LIFT = 0.4;
const PROBE_ABOVE = 0.5;
const SMOOTH_TIME = 0.08;
// The steepest a sole turns to follow the ground
const MAX_SOLE_TILT = (35 * Math.PI) / 180;

/**
 * Plants humanoid characters' feet on the collision world's ground (FootIKComponent): edits the
 * local pose the animation and face layers left — the pelvis translation, both legs' upper and
 * lower bone and foot rotations — before SkeletonPoseSystem composes it. Only the few nodes from
 * the scene roots to the feet are composed here, in the model's space.
 *
 * The clip's feet stand on the level the character stands at (its movement's ground point);
 * each foot's ground is found straight below it, and the difference is what the plant takes up
 * (@animation/ik/footPlant). On level ground the plant is zero and the pose is left untouched.
 */
export class FootIKSystem extends System {
  private readonly legs = new WeakMap<GLTFModel, Legs | null>();

  private readonly placement = mat4.create();
  private readonly inverse = mat4.create();
  private readonly toModel = mat3.create();
  private readonly toParent = mat3.create();
  private readonly node = mat4.create();
  private readonly parent = mat4.create();
  private readonly chain: number[] = [];
  private readonly a = vec3.create();
  private readonly b = vec3.create();
  private readonly c = vec3.create();
  private readonly target = vec3.create();
  private readonly pole = vec3.create();
  private readonly up = vec3.create();
  private readonly forward = vec3.create();
  private readonly lift = vec3.create();
  private readonly normal = vec3.create();
  private readonly feetWorld = [vec3.create(), vec3.create()] as const;
  private readonly rootTurn = quat.create();
  private readonly midTurn = quat.create();
  private readonly parentRotation = quat.create();
  private readonly upperRotation = quat.create();
  private readonly lowerRotation = quat.create();
  private readonly footRotation = quat.create();
  private readonly tilt = quat.create();
  private readonly local = quat.create();
  private readonly grounds: [number | undefined, number | undefined] = [undefined, undefined];

  constructor() {
    super('FootIKSystem', SystemPriorities.FOOT_IK, 'render');
  }

  update(deltaTime: number): void {
    const collision = this.world.getSystem<CollisionWorldSystem>(
      CollisionWorldSystem.systemName,
      this.priority,
    );
    if (!collision) return;
    for (const entity of this.world.getEntitiesWithComponents([
      FootIKComponent,
      SkeletonComponent,
      CharacterMovementComponent,
      Transform3DComponent,
    ])) {
      const ik = entity.getComponent<FootIKComponent>(FootIKComponent.componentName);
      const skeleton = entity.getComponent<SkeletonComponent>(SkeletonComponent.componentName);
      const movement = entity.getComponent<CharacterMovementComponent>(
        CharacterMovementComponent.componentName,
      );
      const model = resolveGLTFModel(entity);
      const legs = model && this.legsOf(model);
      const ground = movement.ground;
      if (!ik.enabled || !skeleton.initialized || !legs || !ground || !collision.hasBody(entity)) {
        continue;
      }

      const world = entity
        .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
        .getWorldMatrix(this.placement);
      mat4.invert(this.inverse, world);
      mat3.fromMat4(this.toModel, this.inverse);
      const scale = Math.hypot(world[0], world[1], world[2]);

      // The legs' length, world units; every reach of the plant is a share of it
      this.position(this.a, skeleton, legs, legs.upper[0]);
      this.position(this.b, skeleton, legs, legs.lower[0]);
      this.position(this.c, skeleton, legs, legs.foot[0]);
      const leg = (vec3.distance(this.a, this.b) + vec3.distance(this.b, this.c)) * scale;

      for (let side = 0; side < 2; side++) {
        const foot = this.feetWorld[side];
        this.position(foot, skeleton, legs, legs.foot[side]);
        vec3.transformMat4(foot, foot, world);
        const above = leg * PROBE_ABOVE;
        const hit = collision.castGround(
          [foot[0], ground[1] + above, foot[2]],
          [0, -1, 0],
          above + leg * MAX_DROP,
        );
        this.grounds[side] = hit ? hit.point[1] - ground[1] : undefined;
        const normal = ik.normals[side];
        const follow = Physics.approach(deltaTime, SMOOTH_TIME);
        vec3.lerp(normal, normal, hit ? hit.normal : [0, 1, 0], follow);
        vec3.normalize(normal, normal);
      }
      const plant = ik.plant;
      planFeet(
        plant,
        {
          grounds: this.grounds,
          grounded: !movement.airborne,
          maxDrop: leg * MAX_DROP,
          maxLift: leg * MAX_LIFT,
          smoothTime: SMOOTH_TIME,
        },
        deltaTime,
      );
      if (plant.weight === 0) continue;

      // World up and the character's facing, in the model's space
      vec3.transformMat3(this.up, [0, 1, 0], this.toModel);
      vec3.set(this.forward, world[8], world[9], world[10]);
      vec3.normalize(this.up, this.up);

      this.dropPelvis(skeleton, legs, plant.pelvis);
      for (let side = 0; side < 2; side++) {
        this.plantLeg(skeleton, legs, side, plant.feet[side] - plant.pelvis, ik, plant.weight);
      }
    }
  }

  /** Lowers the hips by `drop` world units (negative = down), in the hips' parent's frame. */
  private dropPelvis(skeleton: SkeletonComponent, legs: Legs, drop: number): void {
    if (drop === 0) return;
    vec3.transformMat3(this.lift, [0, drop, 0], this.toModel);
    const parent = legs.parents[legs.hips];
    if (parent >= 0) {
      this.modelMatrix(this.parent, skeleton, legs, parent);
      mat3.fromMat4(this.toParent, this.parent);
      mat3.invert(this.toParent, this.toParent);
      vec3.transformMat3(this.lift, this.lift, this.toParent);
    }
    const t = skeleton.translations!;
    const at = legs.hips * 3;
    t[at] += this.lift[0];
    t[at + 1] += this.lift[1];
    t[at + 2] += this.lift[2];
  }

  /**
   * Bends one leg so its ankle moves `rise` world units up from where the pose (pelvis dropped)
   * left it, and turns the sole toward the ground's normal.
   */
  private plantLeg(
    skeleton: SkeletonComponent,
    legs: Legs,
    side: number,
    rise: number,
    ik: FootIKComponent,
    weight: number,
  ): void {
    const upper = legs.upper[side];
    const lower = legs.lower[side];
    const foot = legs.foot[side];
    this.modelMatrix(this.parent, skeleton, legs, legs.parents[upper]);
    mat4.getRotation(this.parentRotation, this.parent);
    this.modelMatrix(this.node, skeleton, legs, upper);
    mat4.getTranslation(this.a, this.node);
    mat4.getRotation(this.upperRotation, this.node);
    this.modelMatrix(this.node, skeleton, legs, lower);
    mat4.getTranslation(this.b, this.node);
    mat4.getRotation(this.lowerRotation, this.node);
    this.modelMatrix(this.node, skeleton, legs, foot);
    mat4.getTranslation(this.c, this.node);
    mat4.getRotation(this.footRotation, this.node);

    // The sole turned toward the ground, limited, as much as the plant applies
    vec3.transformMat3(this.normal, ik.normals[side], this.toModel);
    vec3.normalize(this.normal, this.normal);
    quat.rotationTo(this.tilt, this.up, this.normal);
    const angle = quat.getAxisAngle(this.lift, this.tilt);
    quat.setAxisAngle(this.tilt, this.lift, Math.min(angle, MAX_SOLE_TILT) * weight);
    quat.multiply(this.footRotation, this.tilt, this.footRotation);

    const tilted = Math.min(angle, MAX_SOLE_TILT) * weight > 1e-6;
    vec3.transformMat3(this.lift, [0, rise, 0], this.toModel);
    vec3.add(this.target, this.c, this.lift);
    const bends = vec3.squaredLength(this.lift) > 1e-12;
    // Level ground under a level sole: the pose stays exactly the clip's
    if (!bends && !tilted) return;
    if (bends) {
      // The knee bends toward the character's front
      const length = vec3.distance(this.a, this.b);
      vec3.transformMat3(this.pole, this.forward, this.toModel);
      vec3.normalize(this.pole, this.pole);
      vec3.scaleAndAdd(this.pole, this.b, this.pole, length);
      solveTwoBone(this.a, this.b, this.c, this.target, this.pole, this.rootTurn, this.midTurn);
      quat.multiply(this.upperRotation, this.rootTurn, this.upperRotation);
      quat.multiply(this.midTurn, this.rootTurn, this.midTurn);
      quat.multiply(this.lowerRotation, this.midTurn, this.lowerRotation);
    }

    const rotations = skeleton.rotations!;
    this.setLocal(rotations, upper, this.parentRotation, this.upperRotation);
    this.setLocal(rotations, lower, this.upperRotation, this.lowerRotation);
    this.setLocal(rotations, foot, this.lowerRotation, this.footRotation);
  }

  // A node's local rotation that gives it `rotation` under a parent at `parentRotation`
  private setLocal(rotations: Float32Array, node: number, parentRotation: quat, rotation: quat) {
    quat.invert(this.local, parentRotation);
    quat.multiply(this.local, this.local, rotation);
    quat.normalize(this.local, this.local);
    rotations.set(this.local, node * 4);
  }

  private position(out: vec3, skeleton: SkeletonComponent, legs: Legs, node: number): vec3 {
    return mat4.getTranslation(out, this.modelMatrix(this.node, skeleton, legs, node));
  }

  /** The node's model-space matrix from the skeleton's local pose (its ancestors composed). */
  private modelMatrix(out: mat4, skeleton: SkeletonComponent, legs: Legs, node: number): mat4 {
    const chain = this.chain;
    chain.length = 0;
    for (let at = node; at >= 0; at = legs.parents[at]) chain.push(at);
    mat4.identity(out);
    const t = skeleton.translations!;
    const r = skeleton.rotations!;
    const s = skeleton.scales!;
    for (let i = chain.length - 1; i >= 0; i--) {
      const n = chain[i];
      quat.set(this.local, r[n * 4], r[n * 4 + 1], r[n * 4 + 2], r[n * 4 + 3]);
      vec3.set(this.translation, t[n * 3], t[n * 3 + 1], t[n * 3 + 2]);
      vec3.set(this.scale, s[n * 3], s[n * 3 + 1], s[n * 3 + 2]);
      mat4.fromRotationTranslationScale(
        this.scratchLocal,
        this.local,
        this.translation,
        this.scale,
      );
      mat4.multiply(out, out, this.scratchLocal);
    }
    return out;
  }

  private readonly scratchLocal = mat4.create();
  private readonly translation = vec3.create();
  private readonly scale = vec3.create();

  private legsOf(model: GLTFModel): Legs | null {
    let legs = this.legs.get(model);
    if (legs !== undefined) return legs;
    legs = null;
    const binding = model.humanoid;
    if (binding && model.nodes) {
      const node = (bone: (typeof HUMAN_BONES)[number]) => {
        const rig = binding.rig.bones[HUMAN_BONES.indexOf(bone)];
        return rig >= 0 ? binding.nodes[rig] : -1;
      };
      const parents = new Int32Array(model.nodes.length).fill(-1);
      model.nodes.forEach((n, index) => {
        for (const child of n.children) parents[child] = index;
      });
      const found: Legs = {
        hips: node('Hips'),
        upper: [node('LeftUpperLeg'), node('RightUpperLeg')],
        lower: [node('LeftLowerLeg'), node('RightLowerLeg')],
        foot: [node('LeftFoot'), node('RightFoot')],
        parents,
      };
      const all = [found.hips, ...found.upper, ...found.lower, ...found.foot];
      if (all.every((index) => index >= 0)) legs = found;
    }
    this.legs.set(model, legs);
    return legs;
  }
}
