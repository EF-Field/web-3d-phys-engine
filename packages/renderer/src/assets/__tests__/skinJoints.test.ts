import { describe, expect, it } from 'vitest';
import type { GLTFModel, GLTFPrimitiveMaterial } from '../GltfModel';
import { forEachSkinnedMaterial } from '../skinJoints';

const material = (name: string, materialType = 'own') =>
  ({ name, materialType }) as unknown as GLTFPrimitiveMaterial;

const model = {
  nodes: [{ name: 'Root' }, { name: 'Head' }, { name: 'Prop' }],
  skins: [{ joints: [0, 1] }],
  meshes: [
    { primitives: [{ material: material('face') }, { material: material('pbr', 'pbr') }] },
    { primitives: [{ material: material('blade') }] },
  ],
  instances: [{ meshIndex: 0, skinIndex: 0 }, { meshIndex: 1 }],
} as unknown as GLTFModel;

describe('forEachSkinnedMaterial', () => {
  it('visits the picked materials of skinned instances with their joint names', () => {
    const visited: [string, readonly string[]][] = [];
    forEachSkinnedMaterial(
      model,
      (candidate) => {
        const own = candidate as unknown as { name: string; materialType: string };
        return own.materialType === 'own' ? own : undefined;
      },
      (picked, joints) => visited.push([picked.name, joints]),
    );
    expect(visited).toEqual([['face', ['Root', 'Head']]]);
  });

  it('visits nothing of a model without skins', () => {
    let visits = 0;
    forEachSkinnedMaterial(
      { ...model, skins: undefined } as GLTFModel,
      (candidate) => candidate,
      () => visits++,
    );
    expect(visits).toBe(0);
  });
});
