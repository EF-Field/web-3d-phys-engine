import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import { describe, expect, it, vi } from 'vitest';
import { createVfxLibrary, loadEntityVfx } from '../vfxLibrary';

describe('loadEntityVfx dissolve texture preload', () => {
  it('preloads the dissolve ByteSource when packed under an opaque contentId', async () => {
    const entityJson = new TextEncoder().encode(
      JSON.stringify({
        effect: {
          kind: 'dissolve',
          dissolveTexture: 'T_dissolve_noise.png',
          dissolveTextureST: [1, 1, 0, 0],
        },
      }),
    );
    const textureSource = {
      id: '0ca02bbad99e762596de5547',
      read: vi.fn(async () => new Uint8Array([1, 2, 3])),
    };
    const files = new Map([
      ['entity/fx_dissolve.entity.json', { id: 'entity-json-id', read: async () => entityJson }],
      ['textures/T_dissolve_noise.png', textureSource],
    ]);

    const loadTextureSpy = vi.spyOn(AssetLoader, 'loadTexture').mockResolvedValue(undefined);
    try {
      const library = createVfxLibrary({
        file: (path) => files.get(path),
        paths: () => files.keys(),
      });
      const loaded = await loadEntityVfx(library, 'fx_dissolve');
      expect(loadTextureSpy).toHaveBeenCalledTimes(1);
      expect(loadTextureSpy).toHaveBeenCalledWith(textureSource);
      expect(loaded.asset.dissolveTexture).toEqual({
        id: '0ca02bbad99e762596de5547',
        srgb: false,
      });
      expect(loaded.materials.missingTextures).toEqual([]);
    } finally {
      loadTextureSpy.mockRestore();
    }
  });
});
