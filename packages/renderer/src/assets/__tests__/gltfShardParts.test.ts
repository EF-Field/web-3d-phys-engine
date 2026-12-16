import { mat4 } from 'gl-matrix';
import { afterEach, describe, expect, it } from 'vitest';
import { assetRegistry } from '../../webGPU/core/AssetRegistry';
import { GLTF_DEFAULT_MATERIAL, type GLTFModel } from '../GltfModel';
import { gltfShardParts } from '../shardMeshes';

const TEXTURE = 'shard_parts_test_texture';

describe('the parts of a glTF model that break', () => {
  afterEach(() => assetRegistry.removeAsset(TEXTURE));

  it('are all its own materials draw, in their factor over their texels', () => {
    const data = new Uint8ClampedArray([255, 0, 0, 255]);
    assetRegistry.register(TEXTURE, { width: 1, height: 1, data } as unknown as ImageData, {
      type: 'texture',
      dependencies: [],
    });
    const primitive = (baseColorTexture?: string) => ({
      geometry: {},
      material: {
        ...GLTF_DEFAULT_MATERIAL,
        baseColorFactor: [0.5, 1, 1, 1],
        baseColorTexture,
      },
    });
    const model = {
      meshes: [{ name: '', primitives: [primitive(), primitive(TEXTURE)] }],
      instances: [0, 0].map((meshIndex) => ({ meshIndex, worldMatrix: mat4.create(), node: 0 })),
    } as unknown as GLTFModel;
    const parts = gltfShardParts(model);
    expect(parts.map(({ instance, primitive }) => [instance, primitive])).toEqual([
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1],
    ]);
    expect(parts[0].color).toEqual([0.5, 1, 1]);
    expect(parts[0].texture).toBeUndefined();
    expect(parts[1].texture).toEqual({ id: TEXTURE, texels: { width: 1, height: 1, data } });
  });
});
