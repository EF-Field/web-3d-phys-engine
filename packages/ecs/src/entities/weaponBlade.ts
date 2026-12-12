import type { GLTFModel } from '@renderer/assets/GltfModel';
import { jointBoxes } from '@renderer/assets/skinBounds';
import { type ReadonlyMat4, vec3 } from 'gl-matrix';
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

// The weapon's rigid parts by the node of its pose that carries each (`undefined`: the model
// itself), their bounds in that node's frame
type Parts = Map<number | undefined, { min: vec3; max: vec3 }>;

function addBox(
  parts: Parts,
  node: number | undefined,
  low: ArrayLike<number>,
  high: ArrayLike<number>,
  frame: ReadonlyMat4,
): void {
  let part = parts.get(node);
  if (!part) {
    part = {
      min: vec3.fromValues(Infinity, Infinity, Infinity),
      max: vec3.fromValues(-Infinity, -Infinity, -Infinity),
    };
    parts.set(node, part);
  }
  const corner = vec3.create();
  for (let k = 0; k < 8; k++) {
    vec3.set(corner, k & 1 ? high[0] : low[0], k & 2 ? high[1] : low[1], k & 4 ? high[2] : low[2]);
    vec3.transformMat4(corner, corner, frame);
    vec3.min(part.min, part.min, corner);
    vec3.max(part.max, part.max, corner);
  }
}

/**
 * A weapon model's blade: its longest rigid part, the long axis of that part's bounds through
 * their center, as wide as the bounds' larger extent across it and as thick as the smaller,
 * whose axis is its flat side's normal. A rigid part is the model's unskinned meshes together,
 * held as one piece, or a skinned primitive bound wholly to one joint, which carries it (laevat's
 * ultimate sword on `wep_jian_jnt`, beside the ring on `wep_quan_jnt`); a primitive several
 * joints bend is no part. Undefined for a model with none.
 */
export function weaponBladeOf(model: GLTFModel): Omit<WeaponBladeProps, 'host'> | undefined {
  const parts: Parts = new Map();
  for (const instance of model.instances) {
    const skin = instance.skinIndex === undefined ? undefined : model.skins?.[instance.skinIndex];
    for (const { geometry } of model.meshes[instance.meshIndex].primitives) {
      if (!skin) {
        if (instance.skinIndex !== undefined) continue;
        addBox(parts, undefined, geometry.bounds.min, geometry.bounds.max, instance.worldMatrix);
        continue;
      }
      const boxes = jointBoxes(geometry);
      if (boxes.size !== 1) continue;
      const [[joint, box]] = boxes;
      // Into the joint's frame: the vertices are where its bind pose puts them
      const bind = skin.inverseBindMatrices.subarray(joint * 16, joint * 16 + 16);
      addBox(parts, skin.joints[joint], box.min, box.max, bind);
    }
  }
  let blade: { node: number | undefined; size: vec3; min: vec3; max: vec3 } | undefined;
  for (const [node, { min, max }] of parts) {
    const size = vec3.subtract(vec3.create(), max, min);
    if (!blade || Math.max(...size) > Math.max(...blade.size)) blade = { node, size, min, max };
  }
  if (!blade) return undefined;
  const { node, size, min, max } = blade;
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
    node,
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
        node: blade.node,
      })),
    }),
  );
}
