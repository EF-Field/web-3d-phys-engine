import { Physics } from '@physics';
import { vec3 } from 'gl-matrix';
import { LifecycleComponent } from '../../components/core/LifecycleComponent';
import { AirFlowComponent } from '../../components/physics/AirFlowComponent';
import { AirWaveComponent } from '../../components/physics/AirWaveComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import {
  dealAction,
  dealtSince,
  WorldActionsComponent,
} from '../../components/physics/WorldActionsComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';
import { createAirWaveEntity } from '../../entities/areaEffects/airWave';
import { impactBlast } from '../combat/castPushes';
import { airFlowVelocity } from './airFlow';
import { airWaveTube, type GroundCast, stepAirWave } from './airWave';
import { CollisionWorldSystem } from './CollisionWorldSystem';

/**
 * Flies the air waves the blades' sweeps throw: each thrown (WorldActionsComponent `airWave`)
 * becomes an entity of its own (AirWaveComponent), and it moves them through the air around them by
 * the line puff law, each frame: the momentum each loses goes to the air of its tube as a push,
 * one that meets the ground turns back off it and what that took goes to the ground there as an
 * impact, and each one's lifetime is what the law leaves it at its speed through the air now —
 * LifecycleSystem removes it once that is none.
 */
export class AirWaveSystem extends System {
  static readonly systemName = 'AirWaveSystem';

  private readonly air = vec3.create();
  // The scene's actions and the serial of the last one read: a record not read before is read
  // from now on, so waves thrown while no one flew them stay unthrown
  private taken: { actions: WorldActionsComponent; serial: number } | undefined;

  constructor() {
    super(AirWaveSystem.systemName, SystemPriorities.AIR_WAVES, 'render');
  }

  update(deltaTime: number): void {
    if (!(deltaTime > 0)) return;
    const out = this.world
      .getEntitiesWithComponents([WorldActionsComponent])[0]
      ?.tryGetComponent(WorldActionsComponent);
    if (!out) return;
    this.throwNew(out);
    const { unit } = out;
    const flow = this.world
      .getEntitiesWithComponents([AirFlowComponent])[0]
      ?.tryGetComponent(AirFlowComponent)?.field;
    const collision = this.world.getSystem<CollisionWorldSystem>(
      CollisionWorldSystem.systemName,
      this.priority,
    );
    // The ground in metres
    const ground: GroundCast = (origin, direction, distance) => {
      const hit = collision?.castGround(
        [origin[0] * unit, origin[1] * unit, origin[2] * unit],
        direction,
        distance * unit,
      );
      if (!hit) return undefined;
      const { point, normal } = hit;
      return {
        point: [point[0] / unit, point[1] / unit, point[2] / unit],
        normal,
        distance: hit.distance / unit,
      };
    };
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
      const step = stepAirWave(wave, anchor, air, deltaTime, ground);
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
    this.taken = undefined;
  }

  // The waves thrown since the last update, each laid as an entity of its own
  private throwNew(out: WorldActionsComponent): void {
    const taken = this.taken?.actions === out ? this.taken.serial : out.serial;
    this.taken = { actions: out, serial: out.serial };
    for (const action of dealtSince(out, taken)) {
      if (action.kind !== 'airWave') continue;
      createAirWaveEntity(this.world, { ...action.wave, anchor: action.anchor });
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
