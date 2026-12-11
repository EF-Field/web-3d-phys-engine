import type { VfxEffect } from '@renderer/assets/vfx/types';
import { mat4, quat } from 'gl-matrix';

/**
 * The transform from node `index` of an effect prefab to the effect root (the product of the
 * node chain's local transforms), written into `out`, and whether every node on the chain is
 * active — an inactive GameObject hides everything below it.
 */
export function effectNodeToRoot(effect: VfxEffect, index: number, out: mat4): { active: boolean } {
  mat4.identity(out);
  const local = mat4.create();
  const rotation = quat.create();
  let active = true;
  // Walk to the root, prepending each parent; the guard stops a malformed cycle
  for (let n = index, guard = 0; n >= 0 && guard < effect.nodes.length; guard++) {
    const node = effect.nodes[n];
    if (!node) break;
    active &&= node.active;
    quat.normalize(rotation, node.rotation);
    mat4.fromRotationTranslationScale(local, rotation, node.position, node.scale);
    mat4.multiply(out, local, out);
    n = node.parent;
  }
  return { active };
}

/**
 * Collects node indices suppressed by `effect.lodGroups` (`culledNodes` outside `lod0Nodes`) so
 * ParticleEffectSimulation and EffectMeshSystem render only LOD0 without duplicate LOD1+ draws.
 */
export function collectCulledLodNodes(effect: VfxEffect): Set<number> {
  const culled = new Set<number>();
  if (!effect.lodGroups?.length) return culled;
  const lod0 = new Set<number>();
  for (const group of effect.lodGroups) {
    for (const node of group.lod0Nodes) lod0.add(node);
  }
  for (const group of effect.lodGroups) {
    for (const node of group.culledNodes) {
      if (!lod0.has(node)) culled.add(node);
    }
  }
  return culled;
}
