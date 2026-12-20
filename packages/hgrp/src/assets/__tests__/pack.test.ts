import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { zstdCompressSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { hgrpAssetSet, openHGRPAssetSet } from '../assetSet';
import type { HGRPAssetManifest } from '../manifest';
import { HGRP_PACK_CODECS, importHGRPPackKey } from '../pack';

// The writer's side of pack.ts, as a deployment seals a payload (node:crypto's AES-CTR runs its
// counter over the whole block, as the reader asks WebCrypto to)
function seal(payload: Uint8Array, key: Buffer, compress: boolean): Buffer {
  const encoded = compress ? zstdCompressSync(payload) : Buffer.from(payload);
  const iv = createHash('sha256').update(encoded).digest().subarray(0, 16);
  // A counter near the top of its low 64 bits: the reader must carry into the high half
  iv.fill(0xff, 8, 16);
  const cipher = createCipheriv('aes-256-ctr', key, iv);
  const codec = compress ? HGRP_PACK_CODECS.zstd : HGRP_PACK_CODECS.stored;
  return Buffer.concat([Buffer.from([codec]), iv, cipher.update(encoded), cipher.final()]);
}

const BASE = 'https://cdn.example/hgrp/';

function deployment() {
  const key = randomBytes(32);
  const glb = randomBytes(5000);
  const preset = new TextEncoder().encode(JSON.stringify({ schemaVersion: 1, materials: {} }));
  const manifest: HGRPAssetManifest = {
    files: {
      'pelica/pelica.glb': [0, 0, glb.byteLength, 'c0'],
      'pelica/preset.json': [0, glb.byteLength, preset.byteLength, 'c1'],
      'pelica/T_a.png': [1, 0, glb.byteLength, 'c2'],
    },
    packs: ['p/0a1b.bin', 'p/2c3d.bin'],
    clipIndexes: {},
  };
  const bodies = new Map<string, Uint8Array>([
    [`${BASE}index.bin`, seal(new TextEncoder().encode(JSON.stringify(manifest)), key, true)],
    [`${BASE}p/0a1b.bin`, seal(Buffer.concat([glb, preset]), key, true)],
    [`${BASE}p/2c3d.bin`, seal(glb, key, false)],
  ]);
  const fetchFn = vi.fn(async (url: string) => {
    const body = bodies.get(url);
    return body ? new Response(body) : new Response(null, { status: 404 });
  });
  return { key: key.toString('base64'), glb, fetchFn: fetchFn as unknown as typeof fetch };
}

describe('a packed asset set', () => {
  it('unseals the manifest and reads members of compressed and stored packs back', async () => {
    const { key, glb, fetchFn } = deployment();
    const set = await openHGRPAssetSet(`${BASE}index.bin`, { fetchFn, key });
    const model = set.file('pelica/pelica.glb')!;
    expect(model.id).toBe('c0');
    expect(await model.read()).toEqual(new Uint8Array(glb));
    expect(await set.json('pelica/preset.json', 1, 'convert')).toEqual({
      schemaVersion: 1,
      materials: {},
    });
    expect(await set.file('pelica/T_a.png')!.read()).toEqual(new Uint8Array(glb));
    expect(set.urls()).toEqual([`${BASE}index.bin`, `${BASE}p/0a1b.bin`, `${BASE}p/2c3d.bin`]);
  });

  it('downloads a pack once for its members, and counts it once', async () => {
    const { key, fetchFn } = deployment();
    const set = await openHGRPAssetSet(`${BASE}index.bin`, { fetchFn, key });
    const totals: (number | undefined)[] = [];
    await Promise.all(
      ['pelica/pelica.glb', 'pelica/preset.json'].map((path) =>
        set.file(path)!.read((_, total) => totals.push(total)),
      ),
    );
    await set.file('pelica/pelica.glb')!.read();
    expect(vi.mocked(fetchFn).mock.calls.map(([url]) => url)).toEqual([
      `${BASE}index.bin`,
      `${BASE}p/0a1b.bin`,
    ]);
    expect(totals.at(-1)).toBe(0);
  });

  it('refuses a packed manifest without a key', async () => {
    const { fetchFn } = deployment();
    await expect(openHGRPAssetSet(`${BASE}index.bin`, { fetchFn })).rejects.toThrow();
  });

  it('hands a reader its own copy of a shared file, and anyone else the first', async () => {
    const key = randomBytes(32);
    const fetched: string[] = [];
    const fetchFn = (async (url: string) => {
      fetched.push(url.split('/').pop()!);
      return new Response(seal(new Uint8Array([1, 2, 3, 4]), key, false));
    }) as unknown as typeof fetch;
    const set = hgrpAssetSet(
      {
        files: { '_vfx/textures/a.png': [0, 1, 1, 'a', [1, 2, 2, 3]] },
        packs: ['0.bin', '1.bin', '2.bin'],
        readers: { laevat: [0], pelica: [2] },
        clipIndexes: {},
      },
      `${BASE}index.bin`,
      { fetchFn, packKey: await importHGRPPackKey(key.toString('base64')) },
    );
    const read = async (reader?: string) => {
      const source = set.file('_vfx/textures/a.png', reader)!;
      expect(source.id).toBe('a');
      return [...(await source.read())];
    };
    expect(await read('pelica')).toEqual([4]);
    expect(await read('laevat')).toEqual([2]);
    expect(await read('nobody')).toEqual([2]);
    expect(await read()).toEqual([2]);
    expect(fetched).toEqual(['2.bin', '0.bin']);
    const viaLibrary = set.vfxSource().file('textures/a.png', 'pelica')!;
    expect([...(await viaLibrary.read())]).toEqual([4]);
  });
});
