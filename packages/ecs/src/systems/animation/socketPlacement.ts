import { mat4, quat, vec3, type ReadonlyMat4 } from 'gl-matrix';
import { clipTagged } from '@animation/clip/tags';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import type { SocketComponent, SocketFollow } from '../../components/rendering/SocketComponent';
import type { World } from '../../core/ecs/World';

const rotation = quat.create();
const scaling = vec3.create();
const point = vec3.create();
const socket = mat4.create();

/**
 * Where a root carried on a socket sits in the host's model space, from the posed node's model
 * matrix and the socket's local transform below it: the socket itself for a rigid carry,
 * otherwise T(socket · offset, or socket + offset in the host's axes) · R(socket, if followed) ·
 * S(socket's scale, if followed).
 */
export function placeOnSocket(
  out: mat4,
  node: ReadonlyMat4,
  local: ReadonlyMat4,
  follow: SocketFollow | undefined,
): mat4 {
  mat4.multiply(socket, node, local);
  if (!follow) return mat4.copy(out, socket);
  if (follow.offsetSpace === 'host') {
    mat4.getTranslation(point, socket);
    vec3.add(point, point, follow.offset);
  } else {
    vec3.transformMat4(point, follow.offset, socket);
  }
  if (follow.rotation) mat4.getRotation(rotation, socket);
  else quat.identity(rotation);
  if (follow.scale) mat4.getScaling(scaling, socket);
  else vec3.set(scaling, 1, 1, 1);
  return mat4.fromRotationTranslationScale(out, rotation, point, scaling);
}

const IDENTITY = mat4.create();
const placed = mat4.create();
const hostWorld = mat4.create();

/**
 * The frame a socketed entity's own transform sits in (its parentMatrix): the host's world
 * matrix x the posed node (model space, as composed now; identity for a socket on the host's
 * model origin) x the socket's placement. A socket with clip alternatives (byClip) takes the
 * first whose tags the host's playing clip carries; a stowed one sits on its stow place. Undefined while the host has no transform,
 * or no pose yet.
 */
export function socketParent(world: World, socket: SocketComponent, out: mat4): mat4 | undefined {
  const host = world.getEntityById(socket.host);
  const hostTransform = host?.tryGetComponent(Transform3DComponent);
  if (!host || !hostTransform) return undefined;
  const clip =
    socket.byClip.length && !socket.stowed
      ? host.tryGetComponent(AnimGraphComponent)?.current?.clip
      : undefined;
  const alternative = clip && socket.byClip.find((entry) => clipTagged(clip, entry.tags));
  const at = (socket.stowed && socket.stow) || alternative || socket;
  let node: ReadonlyMat4 = IDENTITY;
  if (at.node !== undefined) {
    const pose = host.tryGetComponent(SkeletonComponent)?.worldMatrices;
    // The host's first pose is composed on its first animation tick
    if (!pose) return undefined;
    node = pose.subarray(at.node * 16, at.node * 16 + 16);
  }
  placeOnSocket(placed, node, at.local, socket.follow);
  return mat4.multiply(out, hostTransform.getWorldMatrix(hostWorld), placed);
}
