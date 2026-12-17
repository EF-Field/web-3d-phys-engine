import { Physics } from '@physics';
import type { VfxWindMotor } from '@renderer/assets/vfx/types';
import { mat4 } from 'gl-matrix';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { WindMotorComponent } from '../../components/physics/WindMotorComponent';
import { WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { ParticleEffectComponent } from '../../components/rendering/ParticleEffectComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';
import { createWindMotorEntity } from '../../entities/areaEffects/windMotor';

/**
 * Runs the wind motors of every playing effect (VfxEffect.windMotors) as winds of the world: one
 * entity (WindMotorComponent) for each motor blowing now, placed, turned and sized every frame by
 * its node as the effect's clips pose it, there only while the effect is on stage, the node's
 * chain active and the motor enabled. Runs after ParticleSimulationSystem has brought the effects
 * to the frame's time; the props feel it from the next frame's actions on.
 */
export class EffectWindSystem extends System {
  static readonly systemName = 'EffectWindSystem';

  private readonly root = mat4.create();
  private readonly identity = mat4.create();
  private readonly node = mat4.create();

  constructor() {
    super(EffectWindSystem.systemName, SystemPriorities.EFFECT_WIND, 'render');
  }

  update(): void {
    const unit = this.world
      .getEntitiesWithComponents([WorldActionsComponent])[0]
      ?.tryGetComponent(WorldActionsComponent)?.unit;
    // The winds carried now, by their effect and motor; what no effect blows any more is left
    const carried = new Map<string, string>();
    for (const entity of this.world.getEntitiesWithComponents([WindMotorComponent])) {
      const carrier = entity.tryGetComponent(WindMotorComponent)?.carrier;
      if (carrier) carried.set(`${carrier.effect}:${carrier.index}`, entity.id);
    }
    if (unit !== undefined) {
      for (const entity of this.world.getEntitiesWithComponents([ParticleEffectComponent])) {
        const { effect, simulation } = entity.getComponent<ParticleEffectComponent>(
          ParticleEffectComponent.componentName,
        );
        if (!effect.windMotors?.length || !simulation?.onStage) continue;
        const root =
          entity.tryGetComponent(Transform3DComponent)?.getWorldMatrix(this.root) ?? this.identity;
        effect.windMotors.forEach((motor, index) => {
          const blowing = simulation.windAt(motor, this.node);
          if (!blowing) return;
          mat4.multiply(this.node, root, this.node);
          const placed = placedWindMotor(blowing, this.node, unit);
          if (!placed) return;
          const key = `${entity.id}:${index}`;
          const id = carried.get(key);
          const wind = id === undefined ? undefined : this.world.getEntityById(id);
          carried.delete(key);
          if (!wind) {
            const carrier = { effect: entity.id, index };
            createWindMotorEntity(this.world, { ...placed, carrier });
            return;
          }
          wind
            .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
            .setPosition(placed.at);
          const running = wind.getComponent<WindMotorComponent>(WindMotorComponent.componentName);
          running.motor = placed.motor;
          running.forward = placed.forward;
        });
      }
    }
    for (const id of carried.values()) {
      const gone = this.world.getEntityById(id);
      if (gone) this.world.removeEntity(gone);
    }
  }
}

// An effect's motor on its node's world matrix, in SI: its sizes by the node's scale, its forward
// the node's +z along the ground. None for a box that points straight up or down, which blows
// along no ground
export function placedWindMotor(
  motor: VfxWindMotor,
  m: mat4,
  unit: number,
): { at: Physics.Vec3; forward: [number, number]; motor: Physics.Wind.Motor } | undefined {
  const sx = Math.hypot(m[0], m[1], m[2]) / unit;
  const sy = Math.hypot(m[4], m[5], m[6]) / unit;
  const sz = Math.hypot(m[8], m[9], m[10]) / unit;
  const flat = Math.hypot(m[8], m[10]);
  const pointed = flat > 1e-6 * unit;
  const forward: [number, number] = pointed ? [m[8] / flat, m[10] / flat] : [0, 1];
  const at: Physics.Vec3 = [m[12], m[13], m[14]];
  const { speed, ramp, inward } = motor;
  if (motor.shape === 'ball') {
    const radius = motor.radius * Math.max(sx, sy, sz);
    if (!(radius > 0)) return undefined;
    const angle = (motor.angle * Math.PI) / 180;
    return { at, forward, motor: { kind: 'ball', speed, ramp, inward, radius, angle } };
  }
  const [width, height, length] = [
    2 * motor.halfSize[0] * sx,
    2 * motor.halfSize[1] * sy,
    motor.length * sz,
  ];
  if (!pointed || !(width > 0 && height > 0 && length > 0)) return undefined;
  const { bothWays } = motor;
  return {
    at,
    forward,
    motor: { kind: 'box', speed, ramp, inward, length, width, height, bothWays },
  };
}
