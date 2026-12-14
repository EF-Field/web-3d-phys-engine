import { HUMAN_BONES, type HumanBone } from '@animation/humanoid/humanoid';
import { Physics } from '@physics';
import { mat3, mat4, vec3 } from 'gl-matrix';
import {
  type CastEffect,
  CastEffectsComponent,
  type CastMove,
} from '../../components/combat/CastEffectsComponent';
import { MotionSourceComponent } from '../../components/combat/MotionSourceComponent';
import { StrikingLimbsComponent } from '../../components/combat/StrikingLimbsComponent';
import { WeaponBladeComponent } from '../../components/combat/WeaponBladeComponent';
import { AirWaveSettingsComponent } from '../../components/physics/AirWaveSettingsComponent';
import { AirFlowComponent, type AirFlowField } from '../../components/physics/AirFlowComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { VortexComponent, type VortexLoop } from '../../components/physics/VortexComponent';
import { dealAction, WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { SocketComponent } from '../../components/rendering/SocketComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import type { World } from '../../core/ecs/World';
import { System } from '../../core/ecs/System';
import { airBladeOf, createAirWaveEntity } from '../../entities/areaEffects/airWave';
import { createWaveEntity } from '../../entities/areaEffects/wave';
import { createVortexEntity } from '../../entities/areaEffects/vortex';
import { resolveGLTFModel } from '../animation/skeletonModel';
import { airFlowVelocity } from '../physics/airFlow';
import { CollisionWorldSystem } from '../physics/CollisionWorldSystem';
import { shedLoop } from '../physics/vortex';
import { castCenterOf } from './castCenter';
import {
  impactBlast,
  type Push,
  sweepPush,
  sweepVortex,
  type Vortex,
  wakePush,
} from './castPushes';

const DOWN: [number, number, number] = [0, -1, 0];
// Metres: how near the ground an impact's center lies for its wave to run along it
const GROUND_PROBE = 0.5;
// Metres: how far under its center a slam finds the ground it hits
const SLAM_REACH = 50;
// m/s: a blade whose middle moves slower than this is carried, not swung: it sweeps nothing (a
// swing's middle runs at 10 m/s and more, a weapon carried at a walk at 1 to 2)
const SWINGING = 3;
// m: how far apart two rungs of a swing's vortex shed as the same one may be
const SAME_RUNG = 1e-6;

/**
 * Deals what the characters' bodies and blades do to the world this frame, from the frame's final
 * poses, into the scene's WorldActionsComponent: each sweeping blade's pass since the last frame,
 * both through what it hits and as the momentum it gives the air; each impact of a cast once, of its caster's
 * body's kinetic energy as it fell; and the air each character's body moves through. An impact whose center has not been found
 * goes off nowhere yet. The vortex loops a sweep sheds frame after frame go onto its swing's
 * vortex entity (VortexComponent), which its move keeps the id of. A sweep with an aim throws off an air wave as it ends
 * (CastEffectsComponent.ended) where the scene throws them (AirWaveSettingsComponent), an
 * entity of its own for AirWaveSystem to fly: the air its blade swept, the way it aims, at the
 * blade's fastest. Where the blades and the bodies were for that is kept on
 * their components (WeaponBladeComponent, MotionSourceComponent), so a component used again
 * starts afresh, and what each sweep has done so far on its move (CastMove). The body forces of
 * a cast are ForceFieldSystem's.
 */
export class MotionEffectSystem extends System {
  static readonly systemName = 'MotionEffectSystem';

  // The last number a sweep strike was given
  private struck = 0;
  private readonly placement = mat4.create();
  private readonly centerScratch = mat4.create();
  private readonly basis = mat3.create();
  // The hosts of the blades drawn this frame: they strike with those, not their limbs
  private readonly armed = new Set<string>();
  private readonly air = vec3.create();

  constructor() {
    super(MotionEffectSystem.systemName, SystemPriorities.MOTION_EFFECTS, 'render');
  }

  update(deltaTime: number): void {
    const out = this.world
      .getEntitiesWithComponents([WorldActionsComponent])[0]
      ?.tryGetComponent(WorldActionsComponent);
    if (!out) return;
    out.sweeping.length = 0;
    const collision = this.world.getSystem<CollisionWorldSystem>(
      CollisionWorldSystem.systemName,
      this.priority,
    );
    for (const caster of this.world.getEntitiesWithComponents([CastEffectsComponent])) {
      const casts = caster.getComponent<CastEffectsComponent>(CastEffectsComponent.componentName);
      const source = caster.tryGetComponent(MotionSourceComponent);
      for (const move of casts.active) {
        if (move.effect.kind === 'sweep') out.sweeping.push(this.strikeOf(move));
        if (move.effect.kind === 'impact') this.impact(out, caster, move, source, collision);
      }
      for (const move of casts.ended.splice(0)) this.throwWave(out, caster, move, source);
    }
    if (!(deltaTime > 0)) return;
    const flow = this.world
      .getEntitiesWithComponents([AirFlowComponent])[0]
      ?.tryGetComponent(AirFlowComponent)?.field;
    this.moveBodies(deltaTime, out, flow);
    this.sweepBlades(deltaTime, out);
    this.sweepLimbs(deltaTime, out);
  }

  // An impact of a cast, once, about where it centers: the caster's body hitting the ground sets
  // the air moving out along it with the kinetic energy of its fall, the weight of body and weapon
  // over the height it came down from. Its speed as its clip moves it is not that: a clip may
  // dive faster than anything falls
  private impact(
    out: WorldActionsComponent,
    caster: Entity,
    move: CastMove,
    source: MotionSourceComponent | undefined,
    collision: CollisionWorldSystem | null,
  ): void {
    const effect = move.effect as Extract<CastEffect, { kind: 'impact' }>;
    if (move.dealt) return;
    const { unit } = out;
    const center = castCenterOf(this.world, caster, effect.center, this.centerScratch);
    if (!center) return;
    move.dealt = true;
    // A body of no physique has no energy to set free
    if (!source) return;
    const mass = source.mass + source.weaponMass;
    if (effect.slam !== undefined) {
      const above: Physics.Vec3 = [center[0], center[1] + GROUND_PROBE * unit, center[2]];
      const ground = collision?.castGround(above, DOWN, SLAM_REACH * unit)?.point ?? center;
      const metres: Physics.Vec3 = [ground[0] / unit, ground[1] / unit, ground[2] / unit];
      const energy =
        effect.slam * mass * Physics.const.GRAVITY * source.jumpHeight * source.gain.impact;
      this.dealImpact(out, metres, energy, source.gain.ground);
      return;
    }
    // The wave runs along the ground: an impact in the air sets none off
    const probe = GROUND_PROBE * unit;
    const above: Physics.Vec3 = [center[0], center[1] + probe, center[2]];
    if (collision && !collision.castGround(above, DOWN, 2 * probe)) return;
    const metres: Physics.Vec3 = [center[0] / unit, center[1] / unit, center[2] / unit];
    const drop = Math.max(0, source.fallFrom - metres[1]);
    const energy = mass * Physics.const.GRAVITY * drop * source.gain.impact;
    this.dealImpact(out, metres, energy, source.gain.ground);
  }

  // An impact's energy, `ground` of it into the ground, the rest into the air: a push on the air
  // at once, and a wave through each running out from it (wave entities), the ground's throwing
  // what lies on it, the air's blowing out along the ground
  private dealImpact(
    out: WorldActionsComponent,
    center: Physics.Vec3,
    energy: number,
    ground: number,
  ): void {
    const share = Math.min(1, Math.max(0, ground));
    dealBlast(this.world, out, center, energy * (1 - share));
    const { unit } = out;
    createWaveEntity(this.world, {
      center: [center[0] * unit, center[1] * unit, center[2] * unit],
      medium: 'ground',
      energy: energy * share,
    });
  }

  // The characters' own motion: the air each walks through
  private moveBodies(
    deltaTime: number,
    out: WorldActionsComponent,
    flow: AirFlowField | undefined,
  ): void {
    const { unit } = out;
    for (const entity of this.world.getEntitiesWithComponents([
      MotionSourceComponent,
      Transform3DComponent,
    ])) {
      const source = entity.getComponent<MotionSourceComponent>(
        MotionSourceComponent.componentName,
      );
      const placement = entity
        .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
        .getWorldMatrix(this.placement);
      const at = vec3.scale(vec3.create(), mat4.getTranslation(vec3.create(), placement), 1 / unit);
      if (!source.placed) {
        source.previous.set(at);
        source.fallFrom = at[1];
        source.placed = true;
        continue;
      }
      const before = source.previous;
      // The top of its fall: a frame it does not move (its logic did not step) is still within it
      if (at[1] > before[1]) source.fallFrom = at[1];
      // The air at the body's middle, m/s
      const air = vec3.zero(this.air);
      if (flow) {
        const middle = vec3.scale(vec3.create(), at, unit);
        middle[1] += 0.5 * source.height * unit;
        vec3.scale(air, airFlowVelocity(air, flow, middle), 1 / unit);
      }
      this.dealPush(out, wakePush(before, at, source.volume, source.height, deltaTime, air));
      before.set(at);
    }
  }

  // Each blade whose wielder has a sweep on and that is swinging (SWINGING), between its ends
  // last frame and now: what it hits, and the momentum it gives the air it goes through
  private sweepBlades(deltaTime: number, out: WorldActionsComponent): void {
    const { unit } = out;
    const armed = this.armed;
    armed.clear();
    for (const entity of this.world.getEntitiesWithComponents([
      WeaponBladeComponent,
      Transform3DComponent,
    ])) {
      const blade = entity.getComponent<WeaponBladeComponent>(WeaponBladeComponent.componentName);
      const placement = entity
        .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
        .getWorldMatrix(this.placement);
      // A blade on a node of the weapon's pose is where that pose puts it; before the weapon
      // has one it is nowhere
      const pose = entity.tryGetComponent(SkeletonComponent)?.worldMatrices;
      const node = blade.node;
      if (node !== undefined) {
        if (!pose) {
          blade.primed = false;
          continue;
        }
        mat4.multiply(placement, placement, pose.subarray(node * 16, node * 16 + 16));
      }
      const from = vec3.transformMat4(vec3.create(), blade.from, placement);
      const to = vec3.transformMat4(vec3.create(), blade.to, placement);
      // A weapon put away on its holder's back is drawn but not held: it strikes nothing
      const shown = drawn(entity) && !entity.tryGetComponent(SocketComponent)?.stowed;
      if (shown) armed.add(blade.host);
      const host = this.world.getEntityById(blade.host);
      const sweeps =
        host
          ?.tryGetComponent(CastEffectsComponent)
          ?.active.filter((move) => move.effect.kind === 'sweep') ?? [];
      const wielder = host?.tryGetComponent(MotionSourceComponent);
      const p = blade.previous;
      // m/s its middle moved at since the last frame
      const swing =
        Math.hypot(
          from[0] + to[0] - p[0] - p[3],
          from[1] + to[1] - p[1] - p[4],
          from[2] + to[2] - p[2] - p[5],
        ) /
        (2 * unit * deltaTime);
      if (shown && blade.primed && sweeps.length > 0 && swing >= SWINGING) {
        const scale = Math.hypot(placement[0], placement[1], placement[2]);
        const before: [number, number, number, number, number, number] = [
          p[0],
          p[1],
          p[2],
          p[3],
          p[4],
          p[5],
        ];
        const radius = this.bladeReach(blade, placement, before, from, to, scale);
        for (const move of sweeps) {
          const effect = move.effect as Extract<CastEffect, { kind: 'sweep' }>;
          dealAction(out, {
            kind: 'sweep',
            strike: this.strikeOf(move),
            mass: wielder
              ? wielder.weaponMass * wielder.gain.strike * wielder.gain.tier[effect.tier]
              : 0,
            tier: effect.tier,
            before,
            from: [from[0], from[1], from[2]],
            to: [to[0], to[1], to[2]],
            radius,
            dt: deltaTime,
          });
        }
        const source = wielder;
        if (source) {
          this.sweepAir(
            out,
            blade,
            placement,
            before,
            from,
            to,
            scale / unit,
            deltaTime,
            sweeps,
            source,
          );
        }
      }
      blade.previous.set(from, 0);
      blade.previous.set(to, 3);
      blade.primed = shown;
    }
  }

  // Each body striking with its limbs (StrikingLimbsComponent) that has a sweep on and holds
  // no drawn weapon (`armed`, filled by sweepBlades): each limb swinging fast (SWINGING), between
  // its ends last frame and now, hits what it passes through as a blade does
  private sweepLimbs(deltaTime: number, out: WorldActionsComponent): void {
    const { unit } = out;
    for (const entity of this.world.getEntitiesWithComponents([
      StrikingLimbsComponent,
      Transform3DComponent,
    ])) {
      const limbs = entity.getComponent<StrikingLimbsComponent>(
        StrikingLimbsComponent.componentName,
      );
      const pose = entity.tryGetComponent(SkeletonComponent)?.worldMatrices;
      const nodes = limbNodes(entity, limbs);
      if (!pose || !nodes || this.armed.has(entity.id) || !drawn(entity)) {
        limbs.primed = false;
        continue;
      }
      const placement = entity
        .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
        .getWorldMatrix(this.placement);
      const scale = Math.hypot(placement[0], placement[1], placement[2]);
      const sweeps =
        entity
          .tryGetComponent(CastEffectsComponent)
          ?.active.filter((move) => move.effect.kind === 'sweep') ?? [];
      const source = entity.tryGetComponent(MotionSourceComponent);
      const from = vec3.create();
      const to = vec3.create();
      limbs.limbs.forEach((limb, i) => {
        const a = nodes[2 * i];
        const b = nodes[2 * i + 1];
        if (a < 0 || b < 0) return;
        vec3.set(from, pose[a * 16 + 12], pose[a * 16 + 13], pose[a * 16 + 14]);
        vec3.set(to, pose[b * 16 + 12], pose[b * 16 + 13], pose[b * 16 + 14]);
        vec3.scaleAndAdd(to, to, vec3.subtract(vec3.create(), to, from), limb.reach);
        vec3.transformMat4(from, from, placement);
        vec3.transformMat4(to, to, placement);
        const p = limbs.previous.subarray(6 * i, 6 * i + 6);
        const swing =
          Math.hypot(
            from[0] + to[0] - p[0] - p[3],
            from[1] + to[1] - p[1] - p[4],
            from[2] + to[2] - p[2] - p[5],
          ) /
          (2 * unit * deltaTime);
        if (limbs.primed && sweeps.length > 0 && swing >= SWINGING) {
          const before: [number, number, number, number, number, number] = [
            p[0],
            p[1],
            p[2],
            p[3],
            p[4],
            p[5],
          ];
          for (const move of sweeps) {
            const effect = move.effect as Extract<CastEffect, { kind: 'sweep' }>;
            dealAction(out, {
              kind: 'sweep',
              strike: this.strikeOf(move),
              mass: source
                ? source.mass * limbs.share * source.gain.strike * source.gain.tier[effect.tier]
                : 0,
              tier: effect.tier,
              before,
              from: [from[0], from[1], from[2]],
              to: [to[0], to[1], to[2]],
              radius: limb.radius * unit,
              dt: deltaTime,
            });
          }
        }
        p.set(from, 0);
        p.set(to, 3);
      });
      limbs.primed = true;
    }
  }

  // How far the blade reaches out of the surface its axis sweeps over this frame, world units:
  // its width and its thickness, each as much as it stands across that surface. A blade cutting
  // edge first sweeps a sheet as thin as it is; one swung flat first, as thick as it is wide
  private bladeReach(
    blade: WeaponBladeComponent,
    placement: mat4,
    before: ArrayLike<number>,
    from: vec3,
    to: vec3,
    scale: number,
  ): number {
    const axis = vec3.subtract(vec3.create(), to, from);
    const moved = vec3.fromValues(
      0.5 * (from[0] + to[0] - before[0] - before[3]),
      0.5 * (from[1] + to[1] - before[1] - before[4]),
      0.5 * (from[2] + to[2] - before[2] - before[5]),
    );
    const out = vec3.cross(vec3.create(), axis, moved);
    const half = blade.radius * scale;
    if (!(vec3.length(out) > 0)) return half;
    vec3.normalize(out, out);
    const normal = vec3.normalize(
      vec3.create(),
      vec3.transformMat3(vec3.create(), blade.normal, mat3.fromMat4(this.basis, placement)),
    );
    const across = vec3.normalize(vec3.create(), vec3.cross(vec3.create(), axis, normal));
    return (
      half * Math.abs(vec3.dot(out, across)) +
      0.5 * blade.thickness * scale * Math.abs(vec3.dot(out, normal))
    );
  }

  // What a blade's pass gives the air, metres: each sweep's share of the blade's speed, never
  // more than the weapon's own momentum over the sweep
  private sweepAir(
    out: WorldActionsComponent,
    blade: WeaponBladeComponent,
    placement: mat4,
    worldBefore: ArrayLike<number>,
    worldFrom: vec3,
    worldTo: vec3,
    scale: number,
    deltaTime: number,
    sweeps: CastMove[],
    source: MotionSourceComponent,
  ): void {
    const metre = 1 / out.unit;
    const before = Array.from(worldBefore, (value) => value * metre);
    const from = vec3.scale(vec3.create(), worldFrom, metre);
    const to = vec3.scale(vec3.create(), worldTo, metre);
    const moved = vec3.fromValues(
      0.5 * (from[0] + to[0] - before[0] - before[3]),
      0.5 * (from[1] + to[1] - before[1] - before[4]),
      0.5 * (from[2] + to[2] - before[2] - before[5]),
    );
    const speed = vec3.length(moved) / deltaTime;
    vec3.normalize(moved, moved);
    const normal = vec3.normalize(
      vec3.create(),
      vec3.transformMat3(vec3.create(), blade.normal, mat3.fromMat4(this.basis, placement)),
    );
    // Across the blade in its flat side
    const across = vec3.normalize(
      vec3.create(),
      vec3.cross(vec3.create(), vec3.subtract(vec3.create(), to, from), normal),
    );
    const front =
      blade.thickness * scale * Math.abs(vec3.dot(moved, across)) +
      2 * blade.radius * scale * Math.abs(vec3.dot(moved, normal));
    for (const move of sweeps) {
      const effect = move.effect as Extract<CastEffect, { kind: 'sweep' }>;
      // The way the blade's middle went, from where it stood as the sweep began
      const charge = (move.wave ??= {
        path: [
          0.5 * (before[0] + before[3]),
          0.5 * (before[1] + before[4]),
          0.5 * (before[2] + before[5]),
        ],
      });
      charge.path.push(0.5 * (from[0] + to[0]), 0.5 * (from[1] + to[1]), 0.5 * (from[2] + to[2]));
      const gain = source.gain.strike * source.gain.tier[effect.tier];
      const given = move.given ?? 0;
      // The weapon gives the air no more than the momentum it has itself
      const left = gain * source.weaponMass * speed - given;
      const push = sweepPush(
        before,
        from,
        to,
        blade.radius * scale,
        front,
        deltaTime,
        effect.share * gain,
        left,
      );
      const pushed = push ? Math.hypot(...push.impulse) : 0;
      this.dealPush(out, push);
      const shed = sweepVortex(
        before,
        from,
        to,
        normal,
        2 * blade.radius * scale,
        deltaTime,
        gain,
        left - pushed,
      );
      move.given = given + pushed + (shed?.impulse ?? 0);
      if (shed) {
        this.dealVortex(out, shed.vortex);
        this.shedVortex(move, shed.vortex, out.unit);
      }
    }
  }

  // A sweep with an aim throws off an air blade as it ends, along the way its blade's middle
  // went: the way its hit volumes reach from where the caster stands now, as its move's tier
  // throws it (AIR_BLADE)
  private throwWave(
    out: WorldActionsComponent,
    caster: Entity,
    move: CastMove,
    source: MotionSourceComponent | undefined,
  ): void {
    const effect = move.effect;
    const charge = move.wave;
    if (effect.kind !== 'sweep' || !effect.aim || !charge || !source) return;
    const thrown = this.world
      .getEntitiesWithComponents([AirWaveSettingsComponent])[0]
      ?.tryGetComponent(AirWaveSettingsComponent)?.thrown;
    if (!thrown) return;
    const transform = caster.tryGetComponent(Transform3DComponent);
    if (!transform) return;
    const facing = mat3.fromMat4(mat3.create(), transform.getWorldMatrix(this.placement));
    const way = vec3.normalize(
      vec3.create(),
      vec3.transformMat3(vec3.create(), effect.aim as unknown as vec3, facing),
    );
    const { path } = charge;
    const middle = 3 * Math.floor(path.length / 6);
    const anchor = path.slice(middle, middle + 3);
    const arc = path.map((value, i) => value - anchor[i % 3]);
    const props = airBladeOf(arc, way, effect.tier);
    if (!props) return;
    const { unit } = out;
    createAirWaveEntity(this.world, {
      ...props,
      anchor: [anchor[0] * unit, anchor[1] * unit, anchor[2] * unit],
      unit,
    });
  }

  // A push worked out in metres, dealt in world units
  private dealPush(out: WorldActionsComponent, push: Push | undefined): void {
    if (!push) return;
    dealAction(out, { kind: 'push', shape: inWorld(push.shape, out.unit), impulse: push.impulse });
  }

  // A loop shed onto its swing's vortex entity, or a vortex of its own where the swing's loops
  // do not follow on (the first, or after the blade went off without shedding)
  private shedVortex(move: CastMove, vortex: Vortex, unit: number): void {
    const loop = vortex.loop.map((p) => [p[0] * unit, p[1] * unit, p[2] * unit]);
    const near = SAME_RUNG * unit;
    const entity = move.vortex === undefined ? undefined : this.world.getEntityById(move.vortex);
    const kept = entity?.tryGetComponent(VortexComponent);
    if (entity && kept) {
      const at = entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName);
      const relative = relativeLoop(loop, at.position);
      if (shedLoop(kept, relative, vortex.circulation, vortex.core, near)) return;
    }
    const born = createVortexEntity(this.world, loop[0]);
    move.vortex = born.id;
    shedLoop(
      born.getComponent<VortexComponent>(VortexComponent.componentName),
      relativeLoop(loop, loop[0]),
      vortex.circulation,
      vortex.core,
      near,
    );
  }

  private dealVortex(out: WorldActionsComponent, vortex: Vortex): void {
    const { unit } = out;
    dealAction(out, {
      kind: 'vortex',
      loop: vortex.loop.map((p) => [p[0] * unit, p[1] * unit, p[2] * unit]) as Vortex['loop'],
      circulation: vortex.circulation,
      core: vortex.core,
    });
  }

  // A blast's push on the air at once, and the wave it sets running along the ground
  private strikeOf(move: CastMove): number {
    move.strike ??= ++this.struck;
    return move.strike;
  }
}

function inWorld<S extends Physics.Volume.Shape>(shape: S, unit: number): S {
  return Physics.Volume.rescale(shape, [0, 0, 0], 1 / unit) as S;
}

/**
 * A blast of `energy` J on the ground at `center` (metres): its push on the air at once, and the
 * wave through the air it sets running out along the ground, as wide as the blast.
 */
export function dealBlast(
  world: World,
  out: WorldActionsComponent,
  center: ArrayLike<number>,
  energy: number,
): void {
  const blast = impactBlast(center, energy);
  if (!blast) return;
  const { unit } = out;
  dealAction(out, {
    kind: 'blast',
    shape: inWorld(blast.shape, unit),
    impulse: blast.impulse,
    speed: blast.speed,
  });
  const { base, radius } = blast.shape;
  createWaveEntity(world, {
    center: [base[0] * unit, base[1] * unit, base[2] * unit],
    medium: 'air',
    energy,
    width: radius,
  });
}

// The skeleton nodes of each limb's bones (2 a limb, -1 for none), from its model's humanoid
// binding; undefined before it has one
function limbNodes(entity: Entity, limbs: StrikingLimbsComponent): Int32Array | undefined {
  if (limbs.nodes) return limbs.nodes;
  const binding = resolveGLTFModel(entity)?.humanoid;
  if (!binding) return undefined;
  const node = (bone: HumanBone) => {
    const rig = binding.rig.bones[HUMAN_BONES.indexOf(bone)];
    return rig >= 0 ? binding.nodes[rig] : -1;
  };
  limbs.nodes = Int32Array.from(limbs.limbs.flatMap((limb) => [node(limb.from), node(limb.to)]));
  return limbs.nodes;
}

// Whether the entity is drawn: one with nothing to draw counts as drawn
function drawn(entity: Entity): boolean {
  return entity.tryGetComponent(MeshRenderComponent)?.visible !== false;
}

function relativeLoop(loop: number[][], origin: ArrayLike<number>): VortexLoop {
  const from = (p: number[]) => [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]];
  return [from(loop[0]), from(loop[1]), from(loop[2]), from(loop[3])];
}
