import { describe, expect, it } from 'vitest';
import { hgrpAssetSet } from '../assetSet';
import type { HGRPAssetManifest } from '../manifest';

const MANIFEST: HGRPAssetManifest = {
  files: {
    'pelica/pelica.glb': 'pelica/pelica.0a1b.glb',
    'pelica/preset.json': 'pelica/preset.2c3d.json',
    'laevat/preset.json': 'laevat/preset.4e5f.json',
    '_global/roster.json': '_global/roster.6a7b.json',
    '_vfx/packs/index.json': '_vfx/packs/index.8c9d.json',
  },
  clipIndexes: {},
};
const MANIFEST_URL = 'https://cdn.example/hgrp/manifest.json';

describe('hgrpAssetSet', () => {
  it('reads files as the engine asset set does', () => {
    const set = hgrpAssetSet(MANIFEST, MANIFEST_URL);
    expect(set.file('pelica/pelica.glb')?.id).toBe(
      'https://cdn.example/hgrp/pelica/pelica.0a1b.glb',
    );
    expect(set.urls()).toHaveLength(6);
  });

  it('lists the files of a kind, narrowed to a folder', () => {
    const set = hgrpAssetSet(MANIFEST, MANIFEST_URL);
    expect([...set.filesOf('preset').keys()]).toEqual(['pelica/preset.json', 'laevat/preset.json']);
    expect([...set.filesOf('preset', 'laevat').keys()]).toEqual(['laevat/preset.json']);
    expect(set.filesOf('battle').size).toBe(0);
    expect(set.filesOf('preset').get('pelica/preset.json')).toBe(set.file('pelica/preset.json'));
  });

  it('hands the effect library its files relative to _vfx/', () => {
    const source = hgrpAssetSet(MANIFEST, MANIFEST_URL).vfxSource();
    expect(source.file('packs/index.json')?.id).toBe(
      'https://cdn.example/hgrp/_vfx/packs/index.8c9d.json',
    );
    expect(source.file('_vfx/packs/index.json')).toBeUndefined();
    expect([...source.paths()]).toEqual(['packs/index.json']);
  });

  it("hands the effect library a reader's own copy of a shared file", async () => {
    const set = hgrpAssetSet(
      {
        files: { '_vfx/textures/a.png': [0, 1, 1, 'a', [1, 2, 2, 3]] },
        packs: ['0.bin', '1.bin', '2.bin'],
        readers: { pelica: [2] },
        clipIndexes: {},
      },
      MANIFEST_URL,
      {
        fetchFn: (async () =>
          new Response(new Uint8Array([1, 2, 3, 4]))) as unknown as typeof fetch,
        packReader: { unseal: async (sealed) => sealed },
      },
    );
    const viaLibrary = set.vfxSource().file('textures/a.png', 'pelica')!;
    expect([...(await viaLibrary.read())]).toEqual([4]);
  });
});
