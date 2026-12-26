import type { GLTFModel, GLTFPrimitiveMaterial } from './GltfModel';

/**
 * Visits the material `pick` chooses of every primitive drawn with a skin, with the names of
 * that skin's joints, in order: what a material that shades in a joint's frame learns its joint
 * from. Primitives of instances with no skin are not visited.
 */
export function forEachSkinnedMaterial<M>(
  model: GLTFModel,
  pick: (material: GLTFPrimitiveMaterial) => M | undefined,
  visit: (material: M, jointNames: readonly string[]) => void,
): void {
  const { skins, nodes } = model;
  if (!skins || !nodes) return;
  for (const instance of model.instances) {
    if (instance.skinIndex === undefined) continue;
    const jointNames = skins[instance.skinIndex].joints.map((node) => nodes[node].name);
    for (const primitive of model.meshes[instance.meshIndex].primitives) {
      const material = pick(primitive.material);
      if (material !== undefined) visit(material, jointNames);
    }
  }
}
