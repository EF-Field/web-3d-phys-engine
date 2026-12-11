import { mat4 } from 'gl-matrix';
import { SkillWeaponComponent } from '../../components/combat/SkillWeaponComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { SocketComponent } from '../../components/rendering/SocketComponent';
import type { Entity } from '../../core/ecs/Entity';
import type { World } from '../../core/ecs/World';
import { socketParent } from '../animation/socketPlacement';

const parent = mat4.create();
const local = mat4.create();

/**
 * The world frame of mount point `point` of the weapon `index` that `host` carries
 * (SkillWeaponComponent): the weapon's pose at that point, its root for a point it lacks.
 * A weapon on a socket is placed from its host's pose as composed now, not where SocketSystem
 * (later in the frame) put it the frame before. Undefined when the host carries no such
 * weapon, or a pose it stands on is not composed yet.
 */
export function carriedWeaponFrame(
  world: World,
  host: Entity,
  index: number,
  point: string,
  out: mat4,
): mat4 | undefined {
  for (const entity of world.getEntitiesWithComponents([SkillWeaponComponent])) {
    const weapon = entity.getComponent<SkillWeaponComponent>(SkillWeaponComponent.componentName);
    if (weapon.host !== host.id || weapon.index !== index) continue;
    const transform = entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName);
    const socket = entity.tryGetComponent(SocketComponent);
    if (socket) {
      if (!socketParent(world, socket, parent)) return undefined;
      mat4.multiply(out, parent, transform.getLocalMatrix(local));
    } else {
      transform.getWorldMatrix(out);
    }
    const mount = weapon.points.get(point);
    if (!mount) return out;
    const skeleton = entity.tryGetComponent(SkeletonComponent);
    if (skeleton) {
      const pose = skeleton.worldMatrices;
      if (!pose) return undefined;
      mat4.multiply(out, out, pose.subarray(mount.node * 16, mount.node * 16 + 16));
    }
    return mat4.multiply(out, out, mount.local);
  }
  return undefined;
}
