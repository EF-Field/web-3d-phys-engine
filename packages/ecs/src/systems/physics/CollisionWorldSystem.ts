import type RAPIER from '@dimforge/rapier3d-simd-compat';
import { mat4, quat, vec3 } from 'gl-matrix';
import type { MeshoptSimplifier } from 'meshoptimizer';
import {
  ColliderComponent,
  type Collider3DShape,
} from '../../components/physics/ColliderComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import type { Vec3 } from '../../types/types';
import { collisionMesh } from './collisionMesh';
import type { Pose, PusherState, StaticChange, StaticShape } from './props/protocol';

type Rapier = typeof RAPIER;

// Collision groups (rapier InteractionGroups: membership in the high 16 bits, filter in the low)
const STATIC = 1 << 0;
const CHARACTER = 1 << 1;
const groups = (membership: number, filter: number) => (membership << 16) | filter;
// Static geometry meets everything; a character's body moves through the static world only.
// The loose props are another world's (PropWorldSystem): a character's body pushes them there.
const STATIC_GROUPS = groups(STATIC, 0xffff);
const CHARACTER_GROUPS = groups(CHARACTER, STATIC);
// What a ground query sees
const GROUND_QUERY = groups(0xffff, STATIC);

// The character controller's tolerances, as shares of the body's height, so they hold at any
// scale the stage draws characters at: the skin it keeps off surfaces, the highest step it
// climbs, the farthest drop it stays glued to the ground over (walking down a slope or a step)
const SKIN = 0.01;
const STEP_HEIGHT = 0.25;
const STEP_MIN_WIDTH = 0.1;
const SNAP_DISTANCE = 0.25;
// Steepest slope walked up, and the slope a character slides down from
const MAX_CLIMB = (50 * Math.PI) / 180;
const MIN_SLIDE = (55 * Math.PI) / 180;
// The least up component of a surface's normal a body stands on rather than slides off
const MIN_SUPPORT_UP = Math.cos(MIN_SLIDE);
const DOWN = { x: 0, y: -1, z: 0 };
// The shortest move rapier's character controller sweeps; a shorter one only depenetrates
const CONTROLLER_MIN_MOVE = 1e-5;

interface Body {
  // Unique among the world's bodies, for the props' mirror of the static ones
  id: number;
  entity: Entity;
  shape: Collider3DShape;
  collider: RAPIER.Collider;
  // What a static body is to the props' mirror, and whether the mirror has it
  mirror?: StaticShape;
  mirrored: boolean;
  controller?: RAPIER.KinematicCharacterController;
  // Where a capsule's center was last moved to: where its pusher in the props' world goes
  center: Vec3 | undefined;
  // The transform the collider was last placed at (static shapes)
  placed: Float32Array;
}

export interface CharacterMove {
  // The bottom of the body after the move, world units
  feet: Vec3;
  // Standing on something after the move
  grounded: boolean;
}

export interface GroundHit {
  point: Vec3;
  normal: Vec3;
  distance: number;
}

/**
 * The 3D collision world: one rapier world holding a collider for every 3D ColliderComponent
 * (ColliderComponent.shape3D) on the entities, and the queries the other systems ask it —
 * moving a character's body through the world (moveCharacter) and casting rays at the static
 * geometry (castGround).
 *
 * Each frame, ahead of the character movement, it brings the world up to the components: a new
 * component gets its collider, one whose entity or component is gone has it removed, `enabled`
 * switches the collider on and off, and a static shape follows its entity's transform. The world
 * holds no dynamic body: it steps once after a change, which is what refreshes rapier's query
 * structures. The loose props live in another world (PropWorldSystem), which mirrors the static
 * colliders (`staticChanges`) and the character bodies (`pushers`).
 *
 * The world is the system's own: created in init (rapier's wasm loads then), freed in destroy.
 */
export class CollisionWorldSystem extends System {
  static readonly systemName = 'CollisionWorldSystem';

  private rapier: Rapier | undefined;
  private physics: RAPIER.World | undefined;
  private readonly bodies = new Map<ColliderComponent, Body>();
  private readonly seen = new Set<ColliderComponent>();
  private nextId = 0;
  // The static colliders' changes since the props' mirror last took them; none kept until it
  // first asks
  private staticLog: StaticChange[] | undefined;
  private readonly matrix = mat4.create();
  private simplifier: typeof MeshoptSimplifier | undefined;
  private readonly rotation = quat.create();
  private readonly translation = vec3.create();

  constructor() {
    super(CollisionWorldSystem.systemName, SystemPriorities.COLLISION_WORLD, 'render');
  }

  async init(): Promise<void> {
    const rapier = (await import('@dimforge/rapier3d-simd-compat')).default;
    await rapier.init();
    this.rapier = rapier;
    this.physics = new rapier.World({ x: 0, y: 0, z: 0 });
    const { MeshoptSimplifier: simplifier } = await import('meshoptimizer');
    await simplifier.ready;
    this.simplifier = simplifier;
  }

  update(): void {
    const physics = this.physics;
    if (!physics) return;
    let changed = false;
    this.seen.clear();
    for (const entity of this.world.getEntitiesWithComponents([ColliderComponent])) {
      const component = entity.getComponent<ColliderComponent>(ColliderComponent.componentName);
      const shape = component.shape3D;
      if (!shape) continue;
      this.seen.add(component);
      let body = this.bodies.get(component);
      if (body && (body.shape !== shape || body.entity !== entity)) {
        this.release(component, body);
        body = undefined;
      }
      if (!body) {
        body = this.create(entity, shape);
        this.bodies.set(component, body);
        changed = true;
      }
      if (body.collider.isEnabled() !== component.enabled) {
        body.collider.setEnabled(component.enabled);
        if (body.mirrored) {
          this.staticLog?.push({ kind: 'enable', id: body.id, enabled: component.enabled });
        }
        changed = true;
      }
      if (shape.kind !== 'capsule' && this.place(body)) changed = true;
    }
    for (const [component, body] of this.bodies) {
      if (!this.seen.has(component)) {
        this.release(component, body);
        changed = true;
      }
    }
    if (changed) physics.step();
  }

  /**
   * The static colliders' changes since the last call, for a mirror of them: the first call
   * lists every static collider there is as added.
   */
  staticChanges(): StaticChange[] {
    if (!this.staticLog) {
      this.staticLog = [];
      for (const body of this.bodies.values()) {
        if (body.mirror) this.staticLog.push(this.added(body));
      }
    }
    const changes = this.staticLog;
    this.staticLog = [];
    return changes;
  }

  /** Every character body there is, where it was last moved to. */
  pushers(): PusherState[] {
    const out: PusherState[] = [];
    for (const body of this.bodies.values()) {
      if (body.shape.kind !== 'capsule' || !body.center) continue;
      const radius = Math.min(body.shape.radius, body.shape.height / 2);
      out.push({
        id: body.id,
        center: body.center,
        halfHeight: body.shape.height / 2 - radius,
        radius,
        enabled: body.collider.isEnabled(),
      });
    }
    return out;
  }

  // Whether `entity` has a body that takes part in collision (an enabled capsule in the world)
  hasBody(entity: Entity): boolean {
    const component = entity.tryGetComponent(ColliderComponent);
    const body = component && this.bodies.get(component);
    return !!body?.controller && component!.enabled && body.collider.isEnabled();
  }

  /**
   * Moves the body of `entity` (a capsule collider) from standing on `feet` by `desired`, world
   * units: it slides along what it meets, climbs steps, and keeps to the ground over small drops.
   * A walk on the ground asks no vertical move (rapier climbs no step under a downward one);
   * staying on the ground down a slope or a step is the snap's. `feet` is the point the body
   * stands on: the capsule floats its skin above it, which the controller keeps off surfaces.
   * Undefined when the entity's body takes no part in collision — no capsule, or disabled —
   * and nothing stops it.
   *
   * A body that `stands` before the move stays standing wherever a walkable surface lies within
   * the snap distance below it, and is set down on it: the controller's own grounded flag only
   * says whether the body ended the move touching the ground, which a bump or a step crossed
   * mid-move leaves false with the ground a hair below. Only a drop deeper than the snap
   * distance, or a surface too steep to stand on, takes the ground away.
   */
  moveCharacter(
    entity: Entity,
    feet: Vec3,
    desired: Vec3,
    stands: boolean,
  ): CharacterMove | undefined {
    const component = entity.tryGetComponent(ColliderComponent);
    const body = component && this.bodies.get(component);
    if (!body?.controller || body.shape.kind !== 'capsule' || !component!.enabled) return undefined;
    const half = body.shape.height / 2 + body.controller.offset();
    body.collider.setTranslation({ x: feet[0], y: feet[1] + half, z: feet[2] });
    const at: Vec3 = [feet[0], feet[1], feet[2]];
    let grounded = false;
    // Edge-case workaround of a rapier bug (rapier3d-compat 0.21): asked to stay put, the
    // controller depenetrates the body with a contact query that measures a capsule against a
    // half-space from the capsule's far side, and lifts a body standing on the endless ground
    // by a quarter of its height every such move. Nothing in this world pushes into a body
    // (static colliders only), so a move of nothing is left out of the controller; standing
    // comes from the support cast below. Drop the guard once the contact query is fixed.
    if (Math.hypot(desired[0], desired[1], desired[2]) >= CONTROLLER_MIN_MOVE) {
      body.controller.computeColliderMovement(
        body.collider,
        { x: desired[0], y: desired[1], z: desired[2] },
        undefined,
        CHARACTER_GROUPS,
      );
      const moved = body.controller.computedMovement();
      at[0] += moved.x;
      at[1] += moved.y;
      at[2] += moved.z;
      body.collider.setTranslation({ x: at[0], y: at[1] + half, z: at[2] });
      grounded = body.controller.computedGrounded();
    }
    if (!grounded && stands) {
      const support = this.physics!.castShape(
        body.collider.translation(),
        body.collider.rotation(),
        DOWN,
        body.collider.shape,
        body.controller.offset(),
        SNAP_DISTANCE * body.shape.height,
        true,
        undefined,
        CHARACTER_GROUPS,
        body.collider,
      );
      if (support && support.normal1.y >= MIN_SUPPORT_UP) {
        at[1] -= support.time_of_impact;
        body.collider.setTranslation({ x: at[0], y: at[1] + half, z: at[2] });
        grounded = true;
      }
    }
    body.center = [at[0], at[1] + half, at[2]];
    return { feet: at, grounded };
  }

  /**
   * The first static surface along the ray from `origin` in the unit direction `direction`,
   * within `maxDistance` world units.
   */
  castGround(origin: Vec3, direction: Vec3, maxDistance: number): GroundHit | undefined {
    const rapier = this.rapier;
    const physics = this.physics;
    if (!rapier || !physics) return undefined;
    const ray = new rapier.Ray(
      { x: origin[0], y: origin[1], z: origin[2] },
      { x: direction[0], y: direction[1], z: direction[2] },
    );
    const hit = physics.castRayAndGetNormal(ray, maxDistance, true, undefined, GROUND_QUERY);
    if (!hit) return undefined;
    const t = hit.timeOfImpact;
    return {
      point: [
        origin[0] + direction[0] * t,
        origin[1] + direction[1] * t,
        origin[2] + direction[2] * t,
      ],
      normal: [hit.normal.x, hit.normal.y, hit.normal.z],
      distance: t,
    };
  }

  // The number of colliders in the world
  get colliderCount(): number {
    return this.physics?.colliders.len() ?? 0;
  }

  destroy(): void {
    this.physics?.free();
    this.physics = undefined;
    this.bodies.clear();
  }

  private create(entity: Entity, shape: Collider3DShape): Body {
    const rapier = this.rapier!;
    const physics = this.physics!;
    let desc: RAPIER.ColliderDesc;
    let mirror: StaticShape | undefined;
    switch (shape.kind) {
      case 'mesh': {
        const mesh =
          shape.tolerance === undefined
            ? shape
            : collisionMesh(this.simplifier!, shape, shape.tolerance);
        desc = rapier.ColliderDesc.trimesh(mesh.positions, mesh.indices);
        mirror = { kind: 'mesh', positions: mesh.positions, indices: mesh.indices };
        break;
      }
      case 'box':
        desc = rapier.ColliderDesc.cuboid(
          shape.halfExtents[0],
          shape.halfExtents[1],
          shape.halfExtents[2],
        );
        mirror = { kind: 'box', halfExtents: shape.halfExtents };
        break;
      case 'plane':
        desc = new rapier.ColliderDesc(new rapier.HalfSpace({ x: 0, y: 1, z: 0 }));
        mirror = { kind: 'plane' };
        break;
      case 'capsule': {
        const radius = Math.min(shape.radius, shape.height / 2);
        desc = rapier.ColliderDesc.capsule(shape.height / 2 - radius, radius);
        break;
      }
    }
    desc.setCollisionGroups(shape.kind === 'capsule' ? CHARACTER_GROUPS : STATIC_GROUPS);
    const collider = physics.createCollider(desc);
    const body: Body = {
      id: this.nextId++,
      entity,
      shape,
      collider,
      mirror,
      mirrored: false,
      center: undefined,
      placed: new Float32Array(7).fill(NaN),
    };
    if (shape.kind === 'capsule') {
      const controller = physics.createCharacterController(SKIN * shape.height);
      controller.setUp({ x: 0, y: 1, z: 0 });
      controller.setSlideEnabled(true);
      controller.enableAutostep(STEP_HEIGHT * shape.height, STEP_MIN_WIDTH * shape.height, false);
      controller.enableSnapToGround(SNAP_DISTANCE * shape.height);
      controller.setMaxSlopeClimbAngle(MAX_CLIMB);
      controller.setMinSlopeSlideAngle(MIN_SLIDE);
      body.controller = controller;
    }
    return body;
  }

  // Places a static collider at its entity's transform (and its box's center); whether it moved
  private place(body: Body): boolean {
    const transform = body.entity.tryGetComponent(Transform3DComponent);
    if (transform) {
      transform.getWorldMatrix(this.matrix);
      mat4.getTranslation(this.translation, this.matrix);
      mat4.getRotation(this.rotation, this.matrix);
    } else {
      vec3.zero(this.translation);
      quat.identity(this.rotation);
    }
    if (body.shape.kind === 'box') {
      const center = vec3.transformQuat(vec3.create(), body.shape.center, this.rotation);
      vec3.add(this.translation, this.translation, center);
    }
    const placed = body.placed;
    const t = this.translation;
    const r = this.rotation;
    if (
      placed[0] === t[0] &&
      placed[1] === t[1] &&
      placed[2] === t[2] &&
      placed[3] === r[0] &&
      placed[4] === r[1] &&
      placed[5] === r[2] &&
      placed[6] === r[3]
    ) {
      return false;
    }
    placed.set([t[0], t[1], t[2], r[0], r[1], r[2], r[3]]);
    body.collider.setTranslation({ x: t[0], y: t[1], z: t[2] });
    body.collider.setRotation({ x: r[0], y: r[1], z: r[2], w: r[3] });
    const log = this.staticLog;
    if (log && body.mirror) {
      log.push(
        body.mirrored ? { kind: 'pose', id: body.id, pose: poseOf(placed) } : this.added(body),
      );
    }
    return true;
  }

  // A static body as added to the props' mirror, where it stands now
  private added(body: Body): StaticChange {
    body.mirrored = true;
    return {
      kind: 'add',
      id: body.id,
      shape: body.mirror!,
      pose: poseOf(body.placed),
      enabled: body.collider.isEnabled(),
    };
  }

  private release(component: ColliderComponent, body: Body): void {
    const physics = this.physics!;
    if (body.controller) physics.removeCharacterController(body.controller);
    if (body.mirrored) this.staticLog?.push({ kind: 'remove', id: body.id });
    physics.removeCollider(body.collider, false);
    this.bodies.delete(component);
  }
}

function poseOf(placed: Float32Array): Pose {
  return [placed[0], placed[1], placed[2], placed[3], placed[4], placed[5], placed[6]];
}
