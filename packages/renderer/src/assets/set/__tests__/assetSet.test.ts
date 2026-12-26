import { describe, expect, it, vi } from 'vitest';
import { assetSet } from '../assetSet';
import type { AssetManifest } from '../manifest';

const MANIFEST: AssetManifest = {
  files: {
    'pelica/pelica.glb': 'pelica/pelica.0a1b.glb',
    'pelica/preset.json': 'pelica/preset.2c3d.json',
    'laevat/preset.json': 'laevat/preset.4e5f.json',
    '_global/roster.json': '_global/roster.6a7b.json',
    '_vfx/packs/index.json': '_vfx/packs/index.8c9d.json',
  },
};
const MANIFEST_URL = 'https://cdn.example/set/manifest.json';

function respond(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

describe('assetSet', () => {
  it('resolves published paths against the manifest URL', () => {
    const set = assetSet(MANIFEST, MANIFEST_URL);
    expect(set.file('pelica/pelica.glb')?.id).toBe(
      'https://cdn.example/set/pelica/pelica.0a1b.glb',
    );
    expect(set.file('pelica/avatar.json')).toBeUndefined();
    expect(set.urls()[0]).toBe(MANIFEST_URL);
    expect(set.urls()).toHaveLength(6);
  });

  it('counts what a download takes, a pack once, and only where the manifest says', () => {
    const paths = ['pelica/pelica.glb', 'laevat/preset.json', 'nobody/preset.json'];
    expect(assetSet(MANIFEST, MANIFEST_URL).downloadBytes(paths)).toBeUndefined();
    const loose = assetSet({ ...MANIFEST, bytes: [1, 2, 4, 8, 16] }, MANIFEST_URL);
    expect(loose.downloadBytes(paths)).toBe(5);
    const packed = assetSet(
      {
        files: { a: [1, 0, 1, 'a'], b: [1, 1, 1, 'b'], c: [0, 0, 1, 'c'] },
        packs: ['0.bin', '1.bin'],
        bytes: [10, 20],
      },
      MANIFEST_URL,
      { packReader: { unseal: async (sealed) => sealed } },
    );
    expect(packed.downloadBytes(['a', 'b'])).toBe(20);
    expect(packed.downloadBytes(['a', 'c'])).toBe(30);
  });

  it('reads a JSON file once and checks its schema version', async () => {
    const fetchFn = vi.fn(async () => respond({ schemaVersion: 2, characters: {} }));
    const set = assetSet(MANIFEST, MANIFEST_URL, {
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    const [a, b] = await Promise.all([
      set.json('_global/roster.json', 2, 'roster.mjs'),
      set.json('_global/roster.json', 2, 'roster.mjs'),
    ]);
    expect(a).toBe(b);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await expect(set.json('pelica/preset.json', 2, 'convert.mjs')).resolves.toBeDefined();
  });

  it('names the cook step on a version mismatch and forgets the failed read', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(respond({ schemaVersion: 1 }))
      .mockResolvedValueOnce(respond({ schemaVersion: 2 }));
    const set = assetSet(MANIFEST, MANIFEST_URL, {
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    await expect(set.json('_global/roster.json', 2, 'hgrp-cook roster')).rejects.toThrow(
      /expected 2 \(re-run hgrp-cook roster\)/,
    );
    await expect(set.json('_global/roster.json', 2, 'hgrp-cook roster')).resolves.toEqual({
      schemaVersion: 2,
    });
    await expect(set.json('pelica/avatar.json', 1, 'convert.mjs')).rejects.toThrow(
      /not in the asset manifest/,
    );
  });
});
