import { Physics } from '@physics';
import { mat3, mat4, vec3 } from 'gl-matrix';
import {
  type CastEffect,
  CastEffectsComponent,
  type CastMove,
} from '../../components/combat/CastEffectsComponent';
import { MotionSourceComponent } from '../../components/combat/MotionSourceComponent';
import { WeaponBladeComponent } from '../../components/combat/WeaponBladeComponent';
import { AirFlowComponent, type AirFlowField } from '../../components/physics/AirFlowComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { dealAction, WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { airFlowVelocity } from '../physics/airFlow';
import { CollisionWorldSystem } from '../physics/CollisionWorldSystem';
import { castCenterOf } from './castCenter';
import { impactBlast, type Push, sweepPush, wakePush } from './castPushes';

const DOWN: [number, number, number] = [0, -1, 0];
// Metres: how near the ground an impact's center lies for its wave to run along it
const GROUND_PROBE = 0.5;

/**
 * Deals what the characters' bodies and blades do to the world this frame, from the frame's final
 * poses, into the scene's WorldActionsComponent: each sweeping blade's pass since the last frame,
 * both through what it hits and as the momentum it gives the air; each impact of a cast once;
 * and the air each character's body moves through. An impact whose center has not been found
 * goes off nowhere yet. It keeps where the blades and the bodies were for that, and how
 * much of its own momentum each sweep's weapon has given. The body forces of a cast are
 * ForceFieldSystem's.
 */
export class MotionEffectSystem extends System {
  static readonly systemName = 'MotionEffectSystem';

  // Where each character was last frame, metres
  private readonly bodies = new WeakMap<MotionSourceComponent, vec3>();
  // N·s each sweep has given the air
  private readonly given = new WeakMap<CastMove, number>();
  // The number each sweep strike goes by for what reads it, and the last one given
  private readonly strikes = new WeakMap<CastMove, number>();
  private struck = 0;
  private readonly placement = mat4.create();
  private readonly centerScratch = mat4.create();
  private readonly basis = mat3.create();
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
    }
    if (!(deltaTime > 0)) return;
    const flow = this.world
      .getEntitiesWithComponents([AirFlowComponent])[0]
      ?.tryGetComponent(AirFlowComponent)?.field;
    this.moveBodies(deltaTime, out, flow);
    this.sweepBlades(deltaTime, out);
  }

  // An impact of a cast, once, about where it centers: a move hitting the ground sets the air
  // moving out along it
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
    // The wave runs along the ground: an impact in the air sets none off
    const probe = GROUND_PROBE * unit;
    const above: Physics.Vec3 = [center[0], center[1] + probe, center[2]];
    if (collision && !collision.castGround(above, DOWN, 2 * probe)) return;
    const metres: Physics.Vec3 = [center[0] / unit, center[1] / unit, center[2] / unit];
    this.dealBlast(out, impactBlast(metres, impactEnergy(source, effect.scale)));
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
      const before = this.bodies.get(source);
      if (!before) {
        this.bodies.set(source, at);
        continue;
      }
      // The air at the body's middle, m/s
      const air = vec3.zero(this.air);
      if (flow) {
        const middle = vec3.scale(vec3.create(), at, unit);
        middle[1] += 0.5 * source.height * unit;
        vec3.scale(air, airFlowVelocity(air, flow, middle), 1 / unit);
      }
      this.dealPush(out, wakePush(before, at, source.volume, source.height, deltaTime, air));
      vec3.copy(before, at);
    }
  }

  // Each blade whose wielder has a sweep on, between its ends last frame and now: what it hits,
  // and the momentum it gives the air it goes through
  private sweepBlades(deltaTime: number, out: WorldActionsComponent): void {
    const { unit } = out;
    for (const entity of this.world.getEntitiesWithComponents([
      WeaponBladeComponent,
      Transform3DComponent,
    ])) {
      const blade = entity.getComponent<WeaponBladeComponent>(WeaponBladeComponent.componentName);
      const placement = entity
        .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
        .getWorldMatrix(this.placement);
      const from = vec3.transformMat4(vec3.create(), blade.from, placement);
      const to = vec3.transformMat4(vec3.create(), blade.to, placement);
      const shown = drawn(entity);
      const host = this.world.getEntityById(blade.host);
      const sweeps =
        host
          ?.tryGetComponent(CastEffectsComponent)
          ?.active.filter((move) => move.effect.kind === 'sweep') ?? [];
      if (shown && blade.primed && sweeps.length > 0) {
        const scale = Math.hypot(placement[0], placement[1], placement[2]);
        const p = blade.previous;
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
            transfer: effect.transfer,
            lift: effect.lift,
            before,
            from: [from[0], from[1], from[2]],
            to: [to[0], to[1], to[2]],
            radius: blade.radius * scale,
            dt: deltaTime,
          });
        }
        const source = host?.tryGetComponent(MotionSourceComponent);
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
      const gain = source.gain.strike * source.gain.tier[effect.tier];
      const given = this.given.get(move) ?? 0;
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
      if (!push) continue;
      this.given.set(move, given + Math.hypot(...push.impulse));
      this.dealPush(out, push);
    }
  }

  // A push worked out in metres, dealt in world units
  private dealPush(out: WorldActionsComponent, push: Push | undefined): void {
    if (!push) return;
    dealAction(out, { kind: 'push', shape: inWorld(push.shape, out.unit), impulse: push.impulse });
  }

  private dealBlast(out: WorldActionsComponent, blast: ReturnType<typeof impactBlast>): void {
    if (!blast) return;
    dealAction(out, {
      kind: 'blast',
      shape: inWorld(blast.shape, out.unit),
      impulse: blast.impulse,
      speed: blast.speed,
    });
  }

  private strikeOf(move: CastMove): number {
    let strike = this.strikes.get(move);
    if (strike === undefined) this.strikes.set(move, (strike = ++this.struck));
    return strike;
  }
}

// J a move of energy coefficient `scale` hitting the ground gives the air: a move of coefficient 1
// sets free its caster's weight through the caster's height, times the caster's impact gain
function impactEnergy(source: MotionSourceComponent, scale: number): number {
  const mass = source.mass + source.weaponMass;
  return scale * mass * Physics.const.GRAVITY * source.height * source.gain.impact;
}

function inWorld<S extends Physics.Volume.Shape>(shape: S, unit: number): S {
  return Physics.Volume.rescale(shape, [0, 0, 0], 1 / unit) as S;
}

// Whether the entity is drawn: one with nothing to draw counts as drawn
function drawn(entity: Entity): boolean {
  return entity.tryGetComponent(MeshRenderComponent)?.visible !== false;
}
