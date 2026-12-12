import { mat4, vec3 } from 'gl-matrix';
import { Physics } from '@physics';
import { growByTransformedBox } from '@renderer/geometry/bounds';
import { ForceFieldComponent } from '../components/physics/ForceFieldComponent';
import { Mesh3DComponent } from '../components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '../components/physics/Transform3DComponent';
import { ModelBoundsComponent } from '../components/rendering/ModelBoundsComponent';
import { SkeletonComponent } from '../components/rendering/SkeletonComponent';
import { Entity } from '../core/ecs/Entity';
import { forceFieldRegion } from '../entities/areaEffects/forceField';

export interface WorldSphere {
  center: [number, number, number];
  radius: number;
}

const scratchPoint = vec3.create();
const scratchMatrix = mat4.create();
const scratchWorld = mat4.create();
const scratchMin = vec3.create();
const scratchMax = vec3.create();

/** The world scale of the entity's model space: its world matrix's x axis length. */
export function entityWorldScale(entity: Entity): number | undefined {
  const world = entity.tryGetComponent(Transform3DComponent)?.getWorldMatrix(scratchWorld);
  return world ? Math.hypot(world[0], world[1], world[2]) : undefined;
}

/**
 * The entity's bind-pose box (ModelBoundsComponent) as a world-space sphere: the box centre
 * through the entity's world matrix, the half-diagonal times its world scale.
 */
export function entityWorldSphere(entity: Entity): WorldSphere | undefined {
  const bounds = entity.tryGetComponent(ModelBoundsComponent);
  const world = entity.tryGetComponent(Transform3DComponent)?.getWorldMatrix(scratchWorld);
  if (!bounds || !world) return undefined;
  const { min, max } = bounds;
  vec3.set(scratchPoint, (min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
  vec3.transformMat4(scratchPoint, scratchPoint, world);
  const radius = (vec3.distance(min, max) / 2) * Math.hypot(world[0], world[1], world[2]);
  return { center: [scratchPoint[0], scratchPoint[1], scratchPoint[2]], radius };
}

/**
 * Where node `node` of the entity's model is this frame, world space: its composed pose
 * (SkeletonComponent.worldMatrices, model space) through the entity's world matrix. Undefined
 * until the skeleton has been posed.
 */
export function jointWorldPosition(
  entity: Entity,
  node: number,
): [number, number, number] | undefined {
  const world = entity.tryGetComponent(Transform3DComponent)?.getWorldMatrix(scratchWorld);
  const matrices = entity.tryGetComponent(SkeletonComponent)?.worldMatrices;
  if (!world || !matrices || node < 0 || (node + 1) * 16 > matrices.length) return undefined;
  mat4.multiply(scratchMatrix, world, matrices.subarray(node * 16, node * 16 + 16) as mat4);
  return [scratchMatrix[12], scratchMatrix[13], scratchMatrix[14]];
}

/**
 * A sphere around all of `spheres`: the enclosing sphere of the farthest-apart pair, which
 * holds the rest for a row or a cluster (not the minimal sphere in general).
 */
export function enclosingSphere(spheres: readonly WorldSphere[]): WorldSphere | undefined {
  if (spheres.length === 0) return undefined;
  let best = spheres[0];
  for (const a of spheres) {
    for (const b of spheres) {
      const dx = b.center[0] - a.center[0];
      const dy = b.center[1] - a.center[1];
      const dz = b.center[2] - a.center[2];
      const gap = Math.hypot(dx, dy, dz);
      const radius = (gap + a.radius + b.radius) / 2;
      if (radius <= best.radius) continue;
      const t = gap > 0 ? (radius - a.radius) / gap : 0;
      best = {
        center: [a.center[0] + dx * t, a.center[1] + dy * t, a.center[2] + dz * t],
        radius,
      };
    }
  }
  return best;
}

/**
 * The world-space box around what the entity occupies, into `min` / `max`: its model's
 * bind-pose box (ModelBoundsComponent), its mesh's box (Mesh3DComponent, once its geometry is
 * known) and a force field's region, each carried by the entity's world matrix. False, and
 * `min` / `max` untouched, when it has none of them.
 */
export function entityWorldBox(entity: Entity, min: vec3, max: vec3): boolean {
  const world = entity.tryGetComponent(Transform3DComponent)?.getWorldMatrix(scratchWorld);
  if (!world) return false;
  vec3.set(scratchMin, Infinity, Infinity, Infinity);
  vec3.set(scratchMax, -Infinity, -Infinity, -Infinity);
  const model = entity.tryGetComponent(ModelBoundsComponent);
  if (model) growByTransformedBox(scratchMin, scratchMax, world, model);
  const mesh = entity.tryGetComponent(Mesh3DComponent);
  const meshBox = mesh?.bounds ?? mesh?.geometryData?.bounds;
  if (meshBox) growByTransformedBox(scratchMin, scratchMax, world, meshBox);
  if (entity.tryGetComponent(ForceFieldComponent)) {
    const [low, high] = Physics.Volume.bounds(forceFieldRegion(entity));
    vec3.min(scratchMin, scratchMin, low);
    vec3.max(scratchMax, scratchMax, high);
  }
  if (!(scratchMin[0] <= scratchMax[0])) return false;
  vec3.copy(min, scratchMin);
  vec3.copy(max, scratchMax);
  return true;
}
