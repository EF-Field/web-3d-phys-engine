import { Physics } from '@physics';
import { quat } from 'gl-matrix';
import { uniformFloat64 } from 'pure-rand/distribution/uniformFloat64';
import { PlayerControlComponent } from '../../components/movement/PlayerControlComponent';
import { ColliderComponent } from '../../components/physics/ColliderComponent';
import { PropLauncherComponent } from '../../components/physics/PropLauncherComponent';
import { RigidPropsComponent } from '../../components/physics/RigidPropsComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { ActiveCameraTag } from '../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../components/rendering/camera/Camera3DComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';
import type { Vec3 } from '../../types/types';
import { showLive, slotOwners } from '../../entities/rigidProps';
import { flightDrag } from './propAir';
import { PropWorldSystem } from './props/main/PropWorldSystem';

/**
 * Throws the launchers' props (PropLauncherComponent) at the controlled character, or at what the
 * camera looks at with none under control, at their rate over the time the prop simulation just
 * moved on: each from where its launcher stands, at a random turn and a size from its range, on
 * the arc (Physics.Motion.launch, gravity alone) that takes it through a random place over the disc
 * about that point, aimed through the drag of still air on it.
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
    const target = this.target();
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
        const from: Vec3 = [position[0] / unit, position[1] / unit, position[2] / unit];
        const to: Vec3 = [aim[0] / unit, aim[1] / unit, aim[2] / unit];
        const { GRAVITY } = Physics.const;
        const drag = flightDrag({ ...field.kinds[launcher.kind], mass: launcher.mass }, scale, 1);
        // One too light for any throw to get it there is thrown as if there were no air, and
        // falls short
        const velocity =
          Physics.Motion.launch(from, to, launcher.speed, GRAVITY, drag) ??
          Physics.Motion.launch(from, to, launcher.speed, GRAVITY)!;
        launcher.owed -= 1;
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
          launcher.mass,
        );
      }
      showLive(source);
    }
  }

  // What the launchers throw at, world units: the middle of the character's body, where its blade
  // meets what comes; what the camera looks at with no character under control; none without a
  // camera
  private target(): ArrayLike<number> | undefined {
    const character = this.world.getEntitiesWithComponents([PlayerControlComponent])[0];
    const feet = character?.tryGetComponent(Transform3DComponent)?.position;
    if (feet) {
      const body = character.tryGetComponent(ColliderComponent)?.shape3D;
      return [feet[0], feet[1] + (body?.kind === 'capsule' ? body.height / 2 : 0), feet[2]];
    }
    return this.world
      .getEntitiesWithComponents([ActiveCameraTag])[0]
      ?.tryGetComponent(Camera3DComponent)?.target;
  }
}
