import { Physics } from '@physics';
import { vec3 } from 'gl-matrix';
import { AirFlowComponent } from '../../components/physics/AirFlowComponent';
import { AirWaveComponent } from '../../components/physics/AirWaveComponent';
import { ColliderComponent } from '../../components/physics/ColliderComponent';
import { RigidPropsComponent } from '../../components/physics/RigidPropsComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { dealAction, WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';
import { createBlastWaveEntity } from '../../entities/areaEffects/blastWave';
import { impactBlast } from '../combat/castPushes';
import { airFlowVelocity } from './airFlow';
import {
  airWaveSpent,
  airWaveTube,
  inAirWave,
  spendAirWave,
  stepAirWave,
  type TubeCast,
} from './airWave';
import { CollisionWorldSystem } from './CollisionWorldSystem';
import { PropState, ROW_FLOATS } from './props/protocol';

/**
 * Flies the air blades the strikes throw (AirWaveComponent, entities of their own), each frame:
 * the air drags each, the momentum it loses going to the air of its crescent as a push; each
 * prop its crescent comes over for the first time costs it the energy of throwing it at its
 * speed (the prop simulation throws it, the blade's air moving it); one that meets the ground
 * gives it all it has left as a blast there and is gone, and one whose energy has run under its
 * end falls apart.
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
    ])) {
      const wave = entity.getComponent<AirWaveComponent>(AirWaveComponent.componentName);
      const transform = entity.getComponent<Transform3DComponent>(
        Transform3DComponent.componentName,
      );
      const { position } = transform;
      // The air it moves through, m/s, at its anchor
      const air: Physics.Vec3 = [0, 0, 0];
      if (flow) {
        airFlowVelocity(this.air, flow, position);
        for (let k = 0; k < 3; k++) air[k] = this.air[k] / unit;
      }
      const tube = entity.tryGetComponent(ColliderComponent)?.shape3D;
      const ground: TubeCast = (direction, distance) => {
        if (tube?.kind !== 'tube' || !collision) return undefined;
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
      const anchor: Physics.Vec3 = [
        position[0] / unit + step.moved[0],
        position[1] / unit + step.moved[1],
        position[2] / unit + step.moved[2],
      ];
      this.shed(out, wave, anchor);
      transform.setPosition([anchor[0] * unit, anchor[1] * unit, anchor[2] * unit]);
      if (step.impact) {
        this.blast(out, step.impact.point, step.impact.energy);
        this.world.removeEntity(entity);
        continue;
      }
      this.throwProps(wave, anchor, unit);
      if (airWaveSpent(wave)) this.world.removeEntity(entity);
    }
  }

  // Without it no blade flies: those flying go with it
  destroy(): void {
    for (const entity of this.world.getEntitiesWithComponents([AirWaveComponent])) {
      this.world.removeEntity(entity);
    }
  }

  // What a blade lost to the air this step, to the air of its crescent, each length its share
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

  // Each prop in what the blade's crescent (metres about `anchor`) swept that it has not thrown yet
  // costs it m·v² at its speed: the kinetic energy the prop takes, and as much again lost in
  // the blow, as when a body far heavier than what it hits carries it along
  private throwProps(wave: AirWaveComponent, anchor: Physics.Vec3, unit: number): void {
    const [low, high] = boundsOf([
      ...airWaveTube(wave, anchor),
      ...airWaveTube(wave, [
        anchor[0] - wave.moved[0],
        anchor[1] - wave.moved[1],
        anchor[2] - wave.moved[2],
      ]),
    ]);
    const speed = Math.hypot(...wave.velocity);
    const point: Physics.Vec3 = [0, 0, 0];
    let spent = 0;
    for (const entity of this.world.getEntitiesWithComponents([RigidPropsComponent])) {
      const props = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
      const field = props.field;
      if (!field) continue;
      const { to } = field;
      const { states } = field.output;
      for (let i = 0; i < props.props.length; i++) {
        if (states[i] === PropState.DORMANT) continue;
        const at = i * ROW_FLOATS;
        point[0] = to[at + 3] / unit;
        point[1] = to[at + 7] / unit;
        point[2] = to[at + 11] / unit;
        if (!inside(point, low, high)) continue;
        if (!inAirWave(wave, anchor, point)) continue;
        const key = `${field.id}:${i}`;
        if (wave.hit.has(key)) continue;
        wave.hit.add(key);
        const prop = props.props[i];
        const scale = prop.scale ?? 1;
        spent += props.kinds[prop.kind].mass * scale ** 3 * speed * speed;
      }
    }
    if (spent > 0) spendAirWave(wave, spent);
  }

  // What a blade had left when it met the ground, the ground's at `point` (metres): a blast
  private blast(out: WorldActionsComponent, point: ArrayLike<number>, energy: number): void {
    const blast = impactBlast(point, energy);
    if (!blast) return;
    const { unit } = out;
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

function boundsOf(tube: Physics.Volume.Capsule[]): [Physics.Vec3, Physics.Vec3] {
  const low: Physics.Vec3 = [Infinity, Infinity, Infinity];
  const high: Physics.Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const capsule of tube) {
    const [a, b] = Physics.Volume.bounds(capsule);
    for (let k = 0; k < 3; k++) {
      low[k] = Math.min(low[k], a[k]);
      high[k] = Math.max(high[k], b[k]);
    }
  }
  return [low, high];
}

function inside(point: Physics.Vec3, low: Physics.Vec3, high: Physics.Vec3): boolean {
  return (
    point[0] >= low[0] &&
    point[0] <= high[0] &&
    point[1] >= low[1] &&
    point[1] <= high[1] &&
    point[2] >= low[2] &&
    point[2] <= high[2]
  );
}

function inWorld<S extends Physics.Volume.Shape>(shape: S, unit: number): S {
  return Physics.Volume.rescale(shape, [0, 0, 0], 1 / unit) as S;
}
