import { mat3, mat4, vec3 } from 'gl-matrix';
import {
  type MotionImpulse,
  MotionImpulsesComponent,
  type MotionMove,
  MotionSourceComponent,
} from '../../components/combat/MotionImpulsesComponent';
import { WeaponBladeComponent } from '../../components/combat/WeaponBladeComponent';
import { AirFlowComponent, type AirFlowField } from '../../components/physics/AirFlowComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';
import { airFlowVelocity } from '../physics/airFlow';
import { slamImpulse, sweepImpulse, wakeImpulse } from './motionImpulse';
import { strikeCenterOf } from './strikeCenter';

// Records kept while nothing reads them
const UNREAD = 256;

/**
 * Works out the momentum the characters' moves give the world this frame
 * (MotionImpulsesComponent.records) from the frame's final poses: what each sweeping blade
 * gives the air it went through since the last frame, what each character's body gives the air
 * it moves through, and what each landing and each impact gives the air around it. It keeps where the blades and the characters were for that, and how much of its
 * own momentum each sweep's weapon has given. Does nothing while the scene's component is off;
 * the records stay until their reader takes them.
 */
export class MotionImpulseSystem extends System {
  static readonly systemName = 'MotionImpulseSystem';

  // The blade's two ends last frame, in metres, by blade
  private readonly blades = new WeakMap<WeaponBladeComponent, Float64Array>();
  // Where each character was last frame and how fast it came there, metres and m/s
  private readonly bodies = new WeakMap<MotionSourceComponent, { at: vec3; velocity: vec3 }>();
  // N·s each sweep has given the air
  private readonly given = new WeakMap<MotionMove, number>();
  private readonly placement = mat4.create();
  private readonly air = vec3.create();
  private readonly basis = mat3.create();
  private readonly centerScratch = mat4.create();

  constructor() {
    super(MotionImpulseSystem.systemName, SystemPriorities.MOTION_IMPULSES, 'render');
  }

  update(deltaTime: number): void {
    const [scene] = this.world.getEntitiesWithComponents([MotionImpulsesComponent]);
    const out = scene?.getComponent<MotionImpulsesComponent>(MotionImpulsesComponent.componentName);
    if (!out) return;
    if (!out.enabled || !(deltaTime > 0)) {
      out.records.length = 0;
      return;
    }
    // Nothing took the last frames' records: they are not kept for ever
    if (out.records.length > UNREAD) out.records.length = 0;
    const metre = 1 / out.unit;
    const records: MotionImpulse[] = [];
    const flow = this.world
      .getEntitiesWithComponents([AirFlowComponent])[0]
      ?.tryGetComponent(AirFlowComponent)?.field;
    this.slams(deltaTime, out, flow, records);
    this.sweeps(deltaTime, out, records);
    // Records are handed over in world units
    for (const record of records) {
      vec3.scale(record.center, record.center, out.unit);
      if (record.shape === 'box') vec3.scale(record.size, record.size, out.unit);
      else {
        record.radius *= out.unit;
        record.height *= out.unit;
      }
      out.records.push(record);
    }
  }

  // The characters' own motion: the air each walks through, its landings and its impacts
  private slams(
    deltaTime: number,
    out: MotionImpulsesComponent,
    flow: AirFlowField | undefined,
    records: MotionImpulse[],
  ): void {
    const metre = 1 / out.unit;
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
      const at = vec3.scale(vec3.create(), mat4.getTranslation(vec3.create(), placement), metre);
      const body = this.bodies.get(source);
      for (const move of source.active) {
        const { effect } = move;
        if (effect.kind === 'sweep' || move.dealt) continue;
        const force = source.force.impact * source.force.power[effect.tier];
        if (effect.kind === 'blast') {
          const center = strikeCenterOf(this.world, entity, effect.center, this.centerScratch);
          // A center the cast has not found yet: the impact waits for it within its hook
          if (!center) continue;
          move.dealt = true;
          const record = slamImpulse(
            vec3.scale(center, center, metre),
            effect.radius,
            effect.energy * force,
          );
          if (record) records.push(record);
          continue;
        }
        move.dealt = true;
        // The speed it came down at: by the frame it lands it has stopped
        const speed = body ? Math.max(0, -body.velocity[1]) : 0;
        const mass = source.mass + source.weaponMass;
        const record = slamImpulse(
          at,
          effect.radius,
          0.5 * mass * speed * speed * effect.share * force,
        );
        if (record) records.push(record);
      }
      if (body) {
        // The air at the body's middle, m/s
        const air = vec3.zero(this.air);
        if (flow) {
          const middle = vec3.scale(vec3.create(), at, out.unit);
          middle[1] += 0.5 * source.height * out.unit;
          vec3.scale(air, airFlowVelocity(air, flow, middle), metre);
        }
        const wake = wakeImpulse(body.at, at, source.volume, source.height, deltaTime, air);
        if (wake) records.push(wake);
        const now = vec3.scale(
          vec3.create(),
          vec3.subtract(vec3.create(), at, body.at),
          1 / deltaTime,
        );
        // A frame it stands still on keeps the speed it stopped from for the landing's hook
        if (vec3.length(now) > 0) vec3.copy(body.velocity, now);
        vec3.copy(body.at, at);
      } else this.bodies.set(source, { at, velocity: vec3.create() });
    }
  }

  private sweeps(deltaTime: number, out: MotionImpulsesComponent, records: MotionImpulse[]): void {
    const metre = 1 / out.unit;
    for (const entity of this.world.getEntitiesWithComponents([
      WeaponBladeComponent,
      Transform3DComponent,
    ])) {
      const blade = entity.getComponent<WeaponBladeComponent>(WeaponBladeComponent.componentName);
      const placement = entity
        .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
        .getWorldMatrix(this.placement);
      const scale = Math.hypot(placement[0], placement[1], placement[2]) * metre;
      const from = vec3.transformMat4(vec3.create(), blade.from, placement);
      const to = vec3.transformMat4(vec3.create(), blade.to, placement);
      vec3.scale(from, from, metre);
      vec3.scale(to, to, metre);
      const normal = vec3.transformMat3(
        vec3.create(),
        blade.normal,
        mat3.fromMat4(this.basis, placement),
      );
      vec3.normalize(normal, normal);
      const before = this.blades.get(blade);
      const source = this.world.getEntityById(blade.host)?.tryGetComponent(MotionSourceComponent);
      if (before && source) {
        const moved = vec3.fromValues(
          0.5 * (from[0] + to[0] - before[0] - before[3]),
          0.5 * (from[1] + to[1] - before[1] - before[4]),
          0.5 * (from[2] + to[2] - before[2] - before[5]),
        );
        const speed = vec3.length(moved) / deltaTime;
        // Across the blade in its flat side
        const across = vec3.cross(vec3.create(), vec3.subtract(vec3.create(), to, from), normal);
        vec3.normalize(across, across);
        vec3.normalize(moved, moved);
        const front =
          blade.thickness * scale * Math.abs(vec3.dot(moved, across)) +
          2 * blade.radius * scale * Math.abs(vec3.dot(moved, normal));
        for (const move of source.active) {
          if (move.effect.kind !== 'sweep') continue;
          const force = source.force.strike * source.force.power[move.effect.tier];
          const given = this.given.get(move) ?? 0;
          // The weapon gives the air no more than the momentum it has itself
          const left = force * source.weaponMass * speed - given;
          const record = sweepImpulse(
            before,
            from,
            to,
            blade.radius * scale,
            front,
            deltaTime,
            move.effect.share * force,
            left,
          );
          if (!record) continue;
          this.given.set(move, given + Math.hypot(...(record.impulse as [number, number, number])));
          records.push(record);
        }
      }
      const kept = before ?? new Float64Array(6);
      kept.set(from, 0);
      kept.set(to, 3);
      this.blades.set(blade, kept);
    }
  }
}
