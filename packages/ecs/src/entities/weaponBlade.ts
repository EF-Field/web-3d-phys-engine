import type { GLTFModel } from '@renderer/assets/GltfModel';
import { vec3 } from 'gl-matrix';
import {
  WeaponBladeComponent,
  type WeaponBladeProps,
} from '../components/combat/WeaponBladeComponent';
import { WakeEmitterComponent } from '../components/physics/WakeEmitterComponent';
import type { Entity } from '../core/ecs/Entity';
import type { World } from '../core/ecs/World';
import type { Vec3 } from '../types/types';

// Where along the blade it stirs the air, as fractions from `from` to `to`
const WAKE_AT = [1 / 6, 1 / 2, 5 / 6];

/**
 * A rigid weapon model's blade: the long axis of its bounds through their center, as wide as
 * the bounds' larger extent across it and as thick as the smaller, whose axis is its flat
 * side's normal. Undefined for a model with no rigid mesh (a skinned weapon is posed
 * by its own skeleton, not held as one piece).
 */
export function weaponBladeOf(model: GLTFModel): Omit<WeaponBladeProps, 'host'> | undefined {
  const min = vec3.fromValues(Infinity, Infinity, Infinity);
  const max = vec3.fromValues(-Infinity, -Infinity, -Infinity);
  const corner = vec3.create();
  for (const instance of model.instances) {
    if (instance.skinIndex !== undefined) continue;
    for (const { geometry } of model.meshes[instance.meshIndex].primitives) {
      const { min: low, max: high } = geometry.bounds;
      for (let k = 0; k < 8; k++) {
        vec3.set(
          corner,
          k & 1 ? high[0] : low[0],
          k & 2 ? high[1] : low[1],
          k & 4 ? high[2] : low[2],
        );
        vec3.transformMat4(corner, corner, instance.worldMatrix);
        vec3.min(min, min, corner);
        vec3.max(max, max, corner);
      }
    }
  }
  if (!(min[0] <= max[0])) return undefined;
  const size = vec3.subtract(vec3.create(), max, min);
  const axis = size[0] >= size[1] && size[0] >= size[2] ? 0 : size[1] >= size[2] ? 1 : 2;
  const center = vec3.lerp(vec3.create(), min, max, 0.5);
  const from: Vec3 = [center[0], center[1], center[2]];
  const to: Vec3 = [center[0], center[1], center[2]];
  from[axis] = min[axis];
  to[axis] = max[axis];
  const [a, b] = [(axis + 1) % 3, (axis + 2) % 3];
  const flat = size[a] <= size[b] ? a : b;
  const normal: Vec3 = [0, 0, 0];
  normal[flat] = 1;
  return {
    from,
    to,
    radius: Math.max(size[a], size[b]) / 2,
    normal,
    thickness: Math.min(size[a], size[b]),
  };
}

/**
 * Makes `entity`, a weapon `host` holds, strike the loose props with `blade` and stir the air
 * along it as it swings in a sweep strike.
 */
export function attachWeaponBlade(
  world: World,
  entity: Entity,
  host: string,
  blade: Omit<WeaponBladeProps, 'host'>,
): void {
  entity.addComponent(world.createComponent(WeaponBladeComponent, { ...blade, host }));
  const length = vec3.distance(blade.from, blade.to);
  entity.addComponent(
    world.createComponent(WakeEmitterComponent, {
      striker: host,
      points: WAKE_AT.map((t) => ({
        local: [
          blade.from[0] + (blade.to[0] - blade.from[0]) * t,
          blade.from[1] + (blade.to[1] - blade.from[1]) * t,
          blade.from[2] + (blade.to[2] - blade.from[2]) * t,
        ],
        radius: length / WAKE_AT.length + blade.radius,
      })),
    }),
  );
}
