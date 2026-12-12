import { Physics } from '@physics';
import { mat3, mat4, vec3 } from 'gl-matrix';
import {
  type CastArea,
  type CastEffect,
  CastEffectsComponent,
  type CastMove,
} from '../../components/combat/CastEffectsComponent';
import { MotionSourceComponent } from '../../components/combat/MotionSourceComponent';
import { WeaponBladeComponent } from '../../components/combat/WeaponBladeComponent';
import { AirFlowComponent, type AirFlowField } from '../../components/physics/AirFlowComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import {
  type DealtAction,
  WorldActionsComponent,
} from '../../components/physics/WorldActionsComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { airFlowVelocity } from '../physics/airFlow';
import { CollisionWorldSystem } from '../physics/CollisionWorldSystem';
import { castCenterOf } from './castCenter';
import { blastEnergy, impactBlast, type Push, sweepPush, wakePush } from './castPushes';

// The latest dealt actions kept for their readers
const KEPT = 256;
const DOWN: [number, number, number] = [0, -1, 0];
// Metres: how near the ground a blast's center lies for its wave to run along it
const GROUND_PROBE = 0.5;

type Dealt = DealtAction extends infer A
  ? A extends DealtAction
    ? Omit<A, 'serial'>
    : never
  : never;

/**
 * Places what the characters' casts and moves do to the world this frame, from the frame's final
 * poses, into the scene's WorldActionsComponent: each held effect of a cast (accelerate, damp,
 * draw) about where it centers, anew every frame; each one-off (a kick, a blast, a landing) once;
 * each sweeping blade's pass since the last frame, both through what it hits and as the momentum
 * it gives the air; and the air each character's body moves through. A cast whose center has not
 * been found acts nowhere yet. It keeps where the blades and the bodies were for that, and how
 * much of its own momentum each sweep's weapon has given.
 */
export class CastEffectSystem extends System {
  static readonly systemName = 'CastEffectSystem';

  // Where each character was last frame and how fast it came there, metres and m/s
  private readonly bodies = new WeakMap<MotionSourceComponent, { at: vec3; velocity: vec3 }>();
  // N·s each sweep has given the air
  private readonly given = new WeakMap<CastMove, number>();
  // Each move's number, for the readers to tell them apart
  private readonly moves = new WeakMap<CastMove, number>();
  private nextMove = 0;
  private readonly placement = mat4.create();
  private readonly centerScratch = mat4.create();
  private readonly basis = mat3.create();
  private readonly air = vec3.create();

  constructor() {
    super(CastEffectSystem.systemName, SystemPriorities.CAST_EFFECTS, 'render');
  }

  update(deltaTime: number): void {
    const out = this.world
      .getEntitiesWithComponents([WorldActionsComponent])[0]
      ?.tryGetComponent(WorldActionsComponent);
    if (!out) return;
    out.held.length = 0;
    out.live.length = 0;
    if (out.dealt.length > KEPT) out.dealt.splice(0, out.dealt.length - KEPT);
    const collision = this.world.getSystem<CollisionWorldSystem>(
      CollisionWorldSystem.systemName,
      this.priority,
    );
    for (const caster of this.world.getEntitiesWithComponents([CastEffectsComponent])) {
      const casts = caster.getComponent<CastEffectsComponent>(CastEffectsComponent.componentName);
      const source = caster.tryGetComponent(MotionSourceComponent);
      for (const move of casts.active) {
        out.live.push(this.idOf(move));
        this.place(out, caster, move, source, collision);
      }
    }
    if (!(deltaTime > 0)) return;
    const flow = this.world
      .getEntitiesWithComponents([AirFlowComponent])[0]
      ?.tryGetComponent(AirFlowComponent)?.field;
    this.moveBodies(deltaTime, out, flow);
    this.sweepBlades(deltaTime, out);
  }

  // A cast's effect about where it centers: the held ones listed, a one-off dealt once
  private place(
    out: WorldActionsComponent,
    caster: Entity,
    move: CastMove,
    source: MotionSourceComponent | undefined,
    collision: CollisionWorldSystem | null,
  ): void {
    const { effect } = move;
    const { unit } = out;
    switch (effect.kind) {
      case 'sweep':
      case 'landing':
        // Their bodies' and blades' own: moveBodies, sweepBlades
        return;
      case 'blast': {
        if (move.dealt) return;
        const center = castCenterOf(this.world, caster, effect.center, this.centerScratch);
        if (!center) return;
        move.dealt = true;
        // A blast runs along the ground: an impact in the air sets none off
        const probe = GROUND_PROBE * unit;
        const above: Physics.Vec3 = [center[0], center[1] + probe, center[2]];
        if (collision && !collision.castGround(above, DOWN, 2 * probe)) return;
        const metres: Physics.Vec3 = [center[0] / unit, center[1] / unit, center[2] / unit];
        const energy = blastEnergy(effect.radius, effect.speed) * impactGain(source, effect);
        this.dealBlast(out, impactBlast(metres, effect.radius, energy));
        return;
      }
      case 'kick': {
        if (move.dealt) return;
        const shape = this.areaOf(caster, effect.area, unit);
        if (!shape) return;
        move.dealt = true;
        this.deal(out, { kind: 'kick', shape, velocity: [...effect.velocity] });
        return;
      }
      case 'accelerate':
      case 'damp':
      case 'draw': {
        const shape = this.areaOf(caster, effect.area, unit);
        if (!shape) return;
        const id = this.idOf(move);
        if (effect.kind === 'accelerate') {
          out.held.push({
            kind: 'accelerate',
            move: id,
            shape,
            acceleration: [...effect.acceleration],
          });
        } else if (effect.kind === 'damp') {
          out.held.push({ kind: 'damp', move: id, shape, rate: effect.rate });
        } else {
          out.held.push({
            kind: 'draw',
            move: id,
            shape,
            speed: effect.speed,
            seconds: move.seconds,
          });
        }
      }
    }
  }

  // The cylinder an area fills about where its cast centers, world units
  private areaOf(
    caster: Entity,
    area: CastArea,
    unit: number,
  ): Physics.Volume.Cylinder | undefined {
    const center = castCenterOf(this.world, caster, area.center, this.centerScratch);
    if (!center) return undefined;
    return {
      kind: 'cylinder',
      base: [center[0], center[1] + area.above * unit, center[2]],
      radius: area.radius * unit,
      height: area.height * unit,
    };
  }

  // The characters' own motion: the air each walks through, and its landings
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
      const body = this.bodies.get(source);
      for (const move of entity.tryGetComponent(CastEffectsComponent)?.active ?? []) {
        const { effect } = move;
        if (effect.kind !== 'landing' || move.dealt) continue;
        move.dealt = true;
        // The speed it came down at: by the frame it lands it has stopped
        const speed = body ? Math.max(0, -body.velocity[1]) : 0;
        const mass = source.mass + source.weaponMass;
        const energy = 0.5 * mass * speed * speed * effect.share * impactGain(source, effect);
        this.dealBlast(out, impactBlast(at, effect.radius, energy));
      }
      if (!body) {
        this.bodies.set(source, { at, velocity: vec3.create() });
        continue;
      }
      // The air at the body's middle, m/s
      const air = vec3.zero(this.air);
      if (flow) {
        const middle = vec3.scale(vec3.create(), at, unit);
        middle[1] += 0.5 * source.height * unit;
        vec3.scale(air, airFlowVelocity(air, flow, middle), 1 / unit);
      }
      this.dealPush(out, wakePush(body.at, at, source.volume, source.height, deltaTime, air));
      const now = vec3.scale(
        vec3.create(),
        vec3.subtract(vec3.create(), at, body.at),
        1 / deltaTime,
      );
      // A frame it stands still on keeps the speed it stopped from for the landing's hook
      if (vec3.length(now) > 0) vec3.copy(body.velocity, now);
      vec3.copy(body.at, at);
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
          this.deal(out, {
            kind: 'sweep',
            move: this.idOf(move),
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
      const gain = source.force.strike * source.force.power[effect.tier];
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
    this.deal(out, { kind: 'push', shape: inWorld(push.shape, out.unit), impulse: push.impulse });
  }

  private dealBlast(out: WorldActionsComponent, blast: ReturnType<typeof impactBlast>): void {
    if (!blast) return;
    this.deal(out, {
      kind: 'blast',
      shape: inWorld(blast.shape, out.unit),
      impulse: blast.impulse,
      speed: blast.speed,
    });
  }

  private deal(out: WorldActionsComponent, action: Dealt): void {
    out.dealt.push({ ...action, serial: ++out.serial } as DealtAction);
  }

  private idOf(move: CastMove): number {
    let id = this.moves.get(move);
    if (id === undefined) this.moves.set(move, (id = ++this.nextMove));
    return id;
  }
}

// How much harder than a real one an impact of a character pushes (MotionSourceComponent)
function impactGain(
  source: MotionSourceComponent | undefined,
  effect: Extract<CastEffect, { kind: 'blast' | 'landing' }>,
): number {
  return source ? source.force.impact * source.force.power[effect.tier] : 1;
}

function inWorld<S extends Physics.Volume.Shape>(shape: S, unit: number): S {
  return Physics.Volume.rescale(shape, [0, 0, 0], 1 / unit) as S;
}

// Whether the entity is drawn: one with nothing to draw counts as drawn
function drawn(entity: Entity): boolean {
  return entity.tryGetComponent(MeshRenderComponent)?.visible !== false;
}
