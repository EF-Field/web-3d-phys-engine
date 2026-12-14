import { Physics } from '@physics';
import { vec3 } from 'gl-matrix';
import { LifecycleComponent } from '../../components/core/LifecycleComponent';
import { AirFlowComponent } from '../../components/physics/AirFlowComponent';
import { AirWaveComponent } from '../../components/physics/AirWaveComponent';
import { ColliderComponent } from '../../components/physics/ColliderComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { dealAction, WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';
import { createBlastWaveEntity } from '../../entities/areaEffects/blastWave';
import { impactBlast } from '../combat/castPushes';
import { airFlowVelocity } from './airFlow';
import { airWaveTube, stepAirWave, type TubeCast } from './airWave';
import { CollisionWorldSystem } from './CollisionWorldSystem';

/**
 * Flies the air waves the blades' sweeps throw (AirWaveComponent, entities of their own): it
 * moves them through the air around them by the line puff law, each frame: the momentum each loses goes to the air of its tube as a push,
 * one that meets the ground turns back off it and what that took goes to the ground there as an
 * impact, and each one's lifetime is what the law leaves it at its speed through the air now —
 * LifecycleSystem removes it once that is none.
 */
export class AirWaveSystem extends System {
  static readonly systemName = 'AirWaveSystem';

  private readonly air = vec3.create();

  constructor() {
    super(AirWaveSystem.systemName, SystemPriorities.AIR_WAVES, 'render');
  }

  update(deltaTime: number): void {
    if (!(deltaTime > 0)) return;
    const out = this.world
      .getEntitiesWithComponents([WorldActionsComponent])[0]
      ?.tryGetComponent(WorldActionsComponent);
    if (!out) return;
    const { unit } = out;
    const flow = this.world
      .getEntitiesWithComponents([AirFlowComponent])[0]
      ?.tryGetComponent(AirFlowComponent)?.field;
    const collision = this.world.getSystem<CollisionWorldSystem>(
      CollisionWorldSystem.systemName,
      this.priority,
    );
    for (const entity of this.world.getEntitiesWithComponents([
      AirWaveComponent,
      Transform3DComponent,
      LifecycleComponent,
    ])) {
      const wave = entity.getComponent<AirWaveComponent>(AirWaveComponent.componentName);
      const transform = entity.getComponent<Transform3DComponent>(
        Transform3DComponent.componentName,
      );
      const { position } = transform;
      const anchor: Physics.Vec3 = [position[0] / unit, position[1] / unit, position[2] / unit];
      // The air it moves through, m/s, at its anchor
      const air: Physics.Vec3 = [0, 0, 0];
      if (flow) {
        airFlowVelocity(this.air, flow, position);
        for (let k = 0; k < 3; k++) air[k] = this.air[k] / unit;
      }
      const tube = entity.tryGetComponent(ColliderComponent)?.shape3D;
      // The ground its collider meets, metres: as wide as the wave is once the step widened it
      const ground: TubeCast = (direction, distance) => {
        if (tube?.kind !== 'tube' || !collision) return undefined;
        tube.radius = wave.radius * unit;
        const hit = collision.castTube(entity, direction, distance * unit);
        if (!hit) return undefined;
        const { point, normal } = hit;
        return {
          point: [point[0] / unit, point[1] / unit, point[2] / unit],
          normal,
          distance: hit.distance / unit,
        };
      };
      const step = stepAirWave(wave, air, deltaTime, ground);
      if (tube?.kind === 'tube') tube.radius = wave.radius * unit;
      this.shed(out, wave, anchor);
      if (step.impact) {
        const blast = impactBlast(step.impact.point, step.impact.energy);
        if (blast) {
          dealAction(out, {
            kind: 'blast',
            shape: inWorld(blast.shape, unit),
            impulse: blast.impulse,
            speed: blast.speed,
          });
          const { base, radius } = blast.shape;
          createBlastWaveEntity(
            this.world,
            [base[0] * unit, base[1] * unit, base[2] * unit],
            radius,
            blast.speed,
          );
        }
      }
      transform.setPosition([
        position[0] + step.moved[0] * unit,
        position[1] + step.moved[1] * unit,
        position[2] + step.moved[2] * unit,
      ]);
      entity
        .getComponent<LifecycleComponent>(LifecycleComponent.componentName)
        .recreate(step.seconds * 1000);
    }
  }

  // Without it no wave flies: those flying go with it
  destroy(): void {
    for (const entity of this.world.getEntitiesWithComponents([AirWaveComponent])) {
      this.world.removeEntity(entity);
    }
  }

  // What a wave lost this step, to the air of its tube, each length of it its share
  private shed(out: WorldActionsComponent, wave: AirWaveComponent, anchor: Physics.Vec3): void {
    const amount = Math.hypot(...wave.shed);
    if (!(amount > 0) || !(wave.length > 0)) return;
    for (const capsule of airWaveTube(wave, anchor)) {
      const share =
        Math.hypot(
          capsule.to[0] - capsule.from[0],
          capsule.to[1] - capsule.from[1],
          capsule.to[2] - capsule.from[2],
        ) / wave.length;
      if (!(share > 0)) continue;
      dealAction(out, {
        kind: 'push',
        shape: inWorld(capsule, out.unit),
        impulse: [wave.shed[0] * share, wave.shed[1] * share, wave.shed[2] * share],
      });
    }
  }
}

function inWorld<S extends Physics.Volume.Shape>(shape: S, unit: number): S {
  return Physics.Volume.rescale(shape, [0, 0, 0], 1 / unit) as S;
}
