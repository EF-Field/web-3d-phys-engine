import { quat } from 'gl-matrix';
import { uniformFloat64 } from 'pure-rand/distribution/uniformFloat64';
import { WeatherComponent } from '../../components/environment/WeatherComponent';
import { PlayerControlComponent } from '../../components/movement/PlayerControlComponent';
import { PropEmitterComponent } from '../../components/physics/PropEmitterComponent';
import { RigidPropsComponent } from '../../components/physics/RigidPropsComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { ActiveCameraTag } from '../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../components/rendering/camera/Camera3DComponent';
import { InstanceRenderComponent } from '../../components/rendering/InstanceRenderComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';
import { slotOwners } from '../../entities/rigidProps';
import type { Vec3 } from '../../types/types';
import { PropWorldSystem } from './props/main/PropWorldSystem';

/**
 * Lets the props of every emitter's field fall at its rate while the weather asks for them
 * (PropEmitterComponent), about the controlled character, or the camera's target without one:
 * each at a random place over the disc, a random turn and a size from the emitter's range, at
 * rest, handed to the prop simulation to fall from there.
 */
export class PropEmitterSystem extends System {
  private readonly rotation = quat.create();

  constructor() {
    super('PropEmitterSystem', SystemPriorities.PROP_EMITTERS, 'render');
  }

  update(deltaTime: number): void {
    const props = this.world.getSystem<PropWorldSystem>(PropWorldSystem.systemName, this.priority);
    if (!props || deltaTime <= 0) return;
    const weather = this.world
      .getEntitiesWithComponents([WeatherComponent])[0]
      ?.tryGetComponent(WeatherComponent);
    const falling = weather?.leavesFalling ?? false;
    const focus = this.focus();
    for (const entity of this.world.getEntitiesWithComponents([
      PropEmitterComponent,
      RigidPropsComponent,
      InstanceRenderComponent,
    ])) {
      const emitter = entity.getComponent<PropEmitterComponent>(PropEmitterComponent.componentName);
      const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
      if (!falling || !focus || field.props.length === 0) {
        emitter.owed = 0;
        continue;
      }
      emitter.owed += emitter.rate * props.stepped;
      const next = () => uniformFloat64(emitter.generator);
      const batches = entity.getComponent<InstanceRenderComponent>(
        InstanceRenderComponent.componentName,
      ).batches;
      const live = field.liveCounts();
      const owners: number[][] = [];
      while (emitter.owed >= 1) {
        // A kind's live props hold its first slots: while it has props out of the world the
        // one let go is the next slot's, and only a kind all in the world gives up one in turn
        const kind = field.props[emitter.next].kind;
        owners[kind] ??= slotOwners(field, kind);
        const index = live[kind] < owners[kind].length ? owners[kind][live[kind]++] : emitter.next;
        // Uniform over the disc's area
        const r = emitter.radius * Math.sqrt(next());
        const a = 2 * Math.PI * next();
        quat.fromEuler(this.rotation, 360 * next(), 360 * next(), 360 * next());
        props.placeProp(
          field,
          index,
          [
            focus[0] + r * Math.cos(a),
            focus[1] + emitter.height * (0.75 + 0.5 * next()),
            focus[2] + r * Math.sin(a),
          ],
          [this.rotation[0], this.rotation[1], this.rotation[2], this.rotation[3]],
          emitter.size[0] + (emitter.size[1] - emitter.size[0]) * next(),
        );
        emitter.owed -= 1;
        emitter.next = (emitter.next + 1) % field.props.length;
      }
      batches.forEach((batch, kind) => {
        if (batch.records.kind === 'upload') batch.records.count = live[kind];
      });
    }
  }

  private focus(): Vec3 | undefined {
    const controlled = this.world.getEntitiesWithComponents([PlayerControlComponent])[0];
    const position = controlled?.tryGetComponent(Transform3DComponent)?.position;
    if (position) return [position[0], position[1], position[2]];
    const camera = this.world.getEntitiesWithComponents([ActiveCameraTag])[0];
    const target = camera?.tryGetComponent(Camera3DComponent)?.target;
    return target ? [target[0], target[1], target[2]] : undefined;
  }
}
