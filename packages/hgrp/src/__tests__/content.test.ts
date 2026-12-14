import { describe, expect, it, vi } from 'vitest';
import { hgrpAssetSet } from '../assets/assetSet';
import type { HGRPAssetManifest } from '../assets/manifest';
import { openHGRPContent } from '../content';
import { HGRP_BATTLE_SCHEMA } from '../formats/battle';

const MANIFEST: HGRPAssetManifest = {
  files: {
    'laevat/battle.json': 'laevat/battle.json',
    '_global/movement.json': '_global/movement.json',
    '_global/formation.json': '_global/formation.json',
    '_global/aiFollow.json': '_global/aiFollow.json',
    '_global/aiGlobal.json': '_global/aiGlobal.json',
  },
  clipIndexes: {},
};

function respond(body: unknown): Response {
  return new Response(JSON.stringify(body));
}

function content() {
  const fetchFn = vi.fn(async (url: string) =>
    url.endsWith('battle.json')
      ? respond({ schemaVersion: HGRP_BATTLE_SCHEMA, skills: { s1: { actions: [] } } })
      : respond({ name: url.split('/').pop() }),
  );
  const assets = hgrpAssetSet(MANIFEST, 'https://cdn.example/hgrp/manifest.json', {
    fetchFn: fetchFn as unknown as typeof fetch,
  });
  return { fetchFn, open: () => openHGRPContent(assets) };
}

describe('openHGRPContent', () => {
  it('reads a battle once, and nothing without a path', async () => {
    const { fetchFn, open } = content();
    const hgrp = await open();
    const [a, b] = await Promise.all([
      hgrp.battle('laevat/battle.json'),
      hgrp.battle('laevat/battle.json'),
    ]);
    expect(a).toBe(b);
    expect(Object.keys(a!.skills)).toEqual(['s1']);
    expect(await hgrp.battle(undefined)).toBeUndefined();
    expect(fetchFn.mock.calls.filter(([url]) => url.endsWith('battle.json'))).toHaveLength(1);
  });

  it('reads the gameplay settings by name, once', async () => {
    const { fetchFn, open } = content();
    const hgrp = await open();
    const settings = await hgrp.gameplaySettings();
    expect(await hgrp.gameplaySettings()).toBe(settings);
    expect(settings.movement).toEqual({ name: 'movement.json' });
    expect(fetchFn).toHaveBeenCalledTimes(4);
  });
});
