import { Physics } from '@physics';
import { mat4, type ReadonlyMat4, vec3 } from 'gl-matrix';
import { LifecycleComponent } from '../../components/core/LifecycleComponent';
import { BreakableComponent } from '../../components/physics/BreakableComponent';
import { ColliderComponent } from '../../components/physics/ColliderComponent';
import { ShardsComponent } from '../../components/physics/ShardsComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import type { World } from '../../core/ecs/World';

// Seconds a body that just broke is still there to be hit: the blade that broke it is through it a
// little before the frame its move's data hits in
const BROKEN_STANDS = 0.3;
// Points along an upright body's axis it is tried at
const ALONG = [0, 0.25, 0.5, 0.75, 1];

/**
 * The bodies a move can strike (BreakableComponent) that reach into `volume`, which is given in
 * metres in the frame `placed`, each with the place it is struck at: the first of the points tried
 * along it. One that has just broken counts where it was struck.
 */
export function bodiesIn(
  world: World,
  volume: Physics.Volume.Shape,
  placed: ReadonlyMat4,
): { id: string; at: vec3 }[] {
  const found: { id: string; at: vec3 }[] = [];
  const into = mat4.invert(mat4.create(), placed);
  if (!into) return found;
  const perUnit = Math.hypot(into[0], into[1], into[2]);
  const local = vec3.create();
  const within = (grown: Physics.Volume.Shape, point: vec3) => {
    vec3.transformMat4(local, point, into);
    return Physics.Volume.contains(grown, [local[0], local[1], local[2]]);
  };
  for (const entity of world.getEntitiesWithComponents([
    BreakableComponent,
    Transform3DComponent,
  ])) {
    const matrix = entity
      .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
      .getWorldMatrix(mat4.create());
    const shape = entity.tryGetComponent(ColliderComponent)?.shape3D;
    const points: vec3[] = [];
    let radius: number;
    if (shape?.kind === 'capsule') {
      radius = shape.radius;
      const foot = mat4.getTranslation(vec3.create(), matrix);
      const length = Math.max(0, shape.height - 2 * radius);
      for (const share of ALONG) {
        points.push(vec3.fromValues(foot[0], foot[1] + radius + share * length, foot[2]));
      }
    } else {
      const { pattern } = entity.getComponent<BreakableComponent>(BreakableComponent.componentName);
      radius = pattern.radius * Math.hypot(matrix[0], matrix[1], matrix[2]);
      points.push(vec3.transformMat4(vec3.create(), pattern.center, matrix));
    }
    const grown = Physics.Volume.inflate(volume, radius * perUnit);
    const at = points.find((point) => within(grown, point));
    if (at) found.push({ id: entity.id, at });
  }
  for (const entity of world.getEntitiesWithComponents([ShardsComponent, LifecycleComponent])) {
    const life = entity.getComponent<LifecycleComponent>(LifecycleComponent.componentName);
    if (life.elapsed > BROKEN_STANDS) continue;
    const { of, point } = entity.getComponent<ShardsComponent>(ShardsComponent.componentName);
    const at = vec3.fromValues(point[0], point[1], point[2]);
    if (within(Physics.Volume.inflate(volume, BROKEN_REACH), at)) found.push({ id: of.id, at });
  }
  return found;
}

// Metres about the place a body was struck at it still reached to
const BROKEN_REACH = 0.5;
