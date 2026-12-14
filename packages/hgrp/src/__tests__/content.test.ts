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

function content(schemaVersion: number = HGRP_BATTLE_SCHEMA, actions: unknown[] = []) {
  const fetchFn = vi.fn(async (url: string) =>
    url.endsWith('battle.json')
      ? respond({ schemaVersion, skills: { s1: { actions } } })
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

  it('upgrades untyped schema 9 hits throughout branches and listeners', async () => {
    const hit = { kind: 'damage', start: 1, end: 2 };
    const branch = { kind: 'branch', then: [hit], else: [hit] };
    const listener = { kind: 'listen', listeners: [{ actions: [branch] }] };
    const hgrp = await content(9, [hit, listener]).open();
    const battle = await hgrp.battle('laevat/battle.json');
    const upgraded = { ...hit, types: [] };
    expect(battle?.schemaVersion).toBe(HGRP_BATTLE_SCHEMA);
    expect(battle?.skills.s1.actions).toEqual([
      upgraded,
      {
        ...listener,
        listeners: [{ actions: [{ ...branch, then: [upgraded], else: [upgraded] }] }],
      },
    ]);
  });

  it('preserves schema 10 damage types and rejects missing ones', async () => {
    const hit = { kind: 'damage', start: 1, end: 2 };
    const actions = [{ ...hit, types: ['fire', 'physical'] }];
    const hgrp = await content(10, actions).open();
    expect((await hgrp.battle('laevat/battle.json'))?.skills.s1.actions).toEqual(actions);
    const invalid = await content(10, [hit]).open();
    await expect(invalid.battle('laevat/battle.json')).rejects.toThrow('invalid damage types');
  });

  it.each([8, 11])('rejects unsupported battle schema %i', async (version) => {
    const hgrp = await content(version).open();
    await expect(hgrp.battle('laevat/battle.json')).rejects.toThrow(`schemaVersion ${version}`);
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
