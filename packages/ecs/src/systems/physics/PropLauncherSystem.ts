import { Physics } from '@physics';
import { quat } from 'gl-matrix';
import { uniformFloat64 } from 'pure-rand/distribution/uniformFloat64';
import { PlayerControlComponent } from '../../components/movement/PlayerControlComponent';
import { PropLauncherComponent } from '../../components/physics/PropLauncherComponent';
import { RigidPropsComponent } from '../../components/physics/RigidPropsComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';
import { showLive, slotOwners } from '../../entities/rigidProps';
import { flightDrag } from './propAir';
import { PropWorldSystem } from './props/PropWorldSystem';

/**
 * Throws the launchers' props (PropLauncherComponent) at the controlled character, at their rate
 * over the time the prop simulation just moved on: each from where its launcher stands, at a
 * random turn and a size from its range, on the arc (Physics.Motion.launch, gravity alone) that
 * lands it at a random place over the disc about the character's feet, aimed through the drag
 * of still air on it. Nothing is thrown with no character under control, nor a prop too light
 * to get there through the air (counted, PropLauncherComponent.missed).
 */
export class PropLauncherSystem extends System {
  static readonly systemName = 'PropLauncherSystem';

  private readonly rotation = quat.create();

  constructor() {
    super(PropLauncherSystem.systemName, SystemPriorities.PROP_LAUNCHERS, 'render');
  }

  update(deltaTime: number): void {
    const props = this.world.getSystem<PropWorldSystem>(PropWorldSystem.systemName, this.priority);
    if (!props || deltaTime <= 0) return;
    const target = this.world
      .getEntitiesWithComponents([PlayerControlComponent])[0]
      ?.tryGetComponent(Transform3DComponent)?.position;
    for (const entity of this.world.getEntitiesWithComponents([
      PropLauncherComponent,
      Transform3DComponent,
    ])) {
      const launcher = entity.getComponent<PropLauncherComponent>(
        PropLauncherComponent.componentName,
      );
      const source = this.world.getEntityById(launcher.field);
      const field = source?.tryGetComponent(RigidPropsComponent);
      const owners = field ? slotOwners(field, launcher.kind) : [];
      if (!target || !source || !field || owners.length === 0) {
        launcher.owed = 0;
        continue;
      }
      launcher.owed += launcher.rate * props.stepped;
      if (launcher.owed < 1) continue;
      const { position } = entity.getComponent<Transform3DComponent>(
        Transform3DComponent.componentName,
      );
      const unit = field.unit;
      const next = () => uniformFloat64(launcher.generator);
      let live = field.liveCounts()[launcher.kind];
      while (launcher.owed >= 1) {
        const r = launcher.spread * unit * Math.sqrt(next());
        const a = 2 * Math.PI * next();
        const aim = [target[0] + r * Math.cos(a), target[1], target[2] + r * Math.sin(a)];
        const scale = launcher.size[0] + (launcher.size[1] - launcher.size[0]) * next();
        const velocity = Physics.Motion.launch(
          [position[0] / unit, position[1] / unit, position[2] / unit],
          [aim[0] / unit, aim[1] / unit, aim[2] / unit],
          launcher.speed,
          Physics.const.GRAVITY,
          flightDrag(field.kinds[launcher.kind], scale, 1),
        );
        launcher.owed -= 1;
        // Too light to get there in time through the air: nothing is thrown, nothing used up
        if (!velocity) {
          launcher.missed++;
          continue;
        }
        // A kind's live props hold its first slots: while it has props out of the world the one
        // thrown is the next slot's, and only once all are out is the oldest thrown again
        let index: number;
        if (live < owners.length) {
          index = owners[live++];
        } else {
          index = owners[launcher.next % owners.length];
          launcher.next = (launcher.next + 1) % owners.length;
        }
        quat.fromEuler(this.rotation, 360 * next(), 360 * next(), 360 * next());
        props.placeProp(
          field,
          index,
          [position[0], position[1], position[2]],
          [this.rotation[0], this.rotation[1], this.rotation[2], this.rotation[3]],
          scale,
          [velocity[0] * unit, velocity[1] * unit, velocity[2] * unit],
        );
      }
      showLive(source);
    }
  }
}
