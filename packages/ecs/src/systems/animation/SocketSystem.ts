import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { SocketComponent } from '../../components/rendering/SocketComponent';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { System } from '@ecs/core/ecs/System';
import { mat4 } from 'gl-matrix';
import { socketParent } from './socketPlacement';

/**
 * Places every socketed entity on its host's posed node: parentMatrix = host world x node
 * world (model space, SkeletonPoseSystem's output this frame; identity for a socket on the
 * host's model origin) x the socket's local transform,
 * followed as the socket says (placeOnSocket). A socket with clip alternatives (byClip) takes
 * the first whose tags the host's playing clip carries. Runs after SkeletonPoseSystem and before extraction, so a carried weapon is drawn with the
 * pose its hand is drawn with.
 */
export class SocketSystem extends System {
  constructor() {
    super('SocketSystem', SystemPriorities.SOCKETS, 'render');
  }

  private readonly parent = mat4.create();

  update(): void {
    for (const entity of this.world.getEntitiesWithComponents([
      SocketComponent,
      Transform3DComponent,
    ])) {
      const socket = entity.getComponent<SocketComponent>(SocketComponent.componentName);
      const transform = entity.getComponent<Transform3DComponent>(
        Transform3DComponent.componentName,
      );
      if (!socketParent(this.world, socket, this.parent)) continue;
      mat4.copy((transform.parentMatrix ??= new Float32Array(16)), this.parent);
    }
  }
}
