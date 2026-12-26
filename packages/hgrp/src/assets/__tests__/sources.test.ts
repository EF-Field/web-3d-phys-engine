import { describe, expect, it, vi } from 'vitest';
import { hgrpAssetSet } from '../assetSet';
import type { ByteSource } from '@renderer/assets/download';
import type { HGRPAssetManifest } from '../manifest';
import {
  hgrpBaseBodies,
  hgrpWeaponAssetId,
  readHGRPCharacterSources,
  readHGRPWeaponLibrary,
} from '../sources';

const browse = { category: 'info', group: 'overview', label: 'ui_idle' } as const;
const MANIFEST: HGRPAssetManifest = {
  files: {
    'pelica/pelica.glb': 'pelica/pelica.glb',
    'pelica/preset.json': 'pelica/preset.json',
    'pelica/vfx.json': 'pelica/vfx.json',
    'pelica/textures/body.ktx2': 'pelica/textures/body.ktx2',
    'pelica/clips/ui_idle.glb': 'pelica/clips/ui_idle.glb',
    'pelica/clips/props/deco0/spin.glb': 'pelica/clips/props/deco0/spin.glb',
    'pelica/world/index.json': 'pelica/world/index.json',
    'laevat/laevat.glb': 'laevat/laevat.glb',
    'laevat/preset.json': 'laevat/preset.json',
    'laevat/battle.json': 'laevat/battle.json',
    'laevat/clips/ui_idle.glb': 'laevat/clips/ui_idle.glb',
    'laevat/clips/unindexed.glb': 'laevat/clips/unindexed.glb',
    '_common/female/clips/run.glb': '_common/female/clips/run.glb',
    'nopreset/nopreset.glb': 'nopreset/nopreset.glb',
    '_weapons/index.json': '_weapons/index.json',
    '_weapons/wpn_sword_01/wpn_sword_01.glb': '_weapons/wpn_sword_01/wpn_sword_01.glb',
    '_weapons/wpn_sword_01/preset.json': '_weapons/wpn_sword_01/preset.json',
    '_weapons/wpn_sword_01/effects.json': '_weapons/wpn_sword_01/effects.json',
    '_weapons/textures/blade.png': '_weapons/textures/blade.png',
  },
  clipIndexes: {
    pelica: { clips: [{ name: 'ui_idle', duration: 2, drivesBody: true, humanoid: true, browse }] },
    laevat: { clips: [{ name: 'ui_idle', duration: 3, drivesBody: true, browse }] },
    '_common/female': {
      clips: [
        {
          name: 'run',
          duration: 1,
          drivesBody: false,
          use: { kind: 'locomotion', slot: 'cycle.run' },
          tags: ['battle'],
          browse: { category: 'movement', group: 'run', label: 'run' },
        },
      ],
    },
  },
};
const BASE = 'https://cdn.example/hgrp/';
const assets = (fetchFn?: typeof fetch) =>
  hgrpAssetSet(MANIFEST, `${BASE}manifest.json`, { fetchFn });
const ids = (files: Record<string, ByteSource>) =>
  Object.fromEntries(Object.entries(files).map(([name, file]) => [name, file.id]));

describe('hgrpBaseBodies', () => {
  it('names the bodies the wardrobe is worn on, not its other models', () => {
    const paths = [
      '_wardrobe/_bodies/body_girl/body_girl.glb',
      '_wardrobe/_bodies/body_girl/preset.json',
      '_wardrobe/pelica/azur_101029/preset.json',
      'body_girl/preset.json',
    ];
    const files = Object.fromEntries(paths.map((path) => [path, path]));
    const set = hgrpAssetSet({ files, clipIndexes: {} }, `${BASE}manifest.json`);
    expect(hgrpBaseBodies(set)).toEqual(['body_girl']);
  });
});

describe('readHGRPCharacterSources', () => {
  it('reads every folder with a preset, its own clips first, then the shared sets', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sources = readHGRPCharacterSources(assets());
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('laevat/clips/unindexed.glb'));
    warn.mockRestore();
    expect(sources.map(({ folder }) => folder)).toEqual(['pelica', 'laevat']);
    const pelica = sources[0].source;
    expect(pelica.clips.map((clip) => [clip.name, clip.own])).toEqual([
      ['ui_idle', true],
      ['_common/female/run', false],
      ['laevat/ui_idle', false],
    ]);
    expect(pelica.clips[0]).toMatchObject({ duration: 2, humanoid: true });
    expect(pelica.clips[1]).toMatchObject({
      folder: '_common/female',
      drivesBody: false,
      humanoid: false,
      use: { kind: 'locomotion', slot: 'cycle.run' },
      tags: ['battle'],
    });
    expect(pelica.clips[2]).toMatchObject({ folder: 'laevat', tags: [], browse });
    expect(ids(pelica.textures)).toEqual({ 'body.ktx2': `${BASE}pelica/textures/body.ktx2` });
    expect(ids(pelica.propClips)).toEqual({
      'props/deco0/spin': `${BASE}pelica/clips/props/deco0/spin.glb`,
    });
    expect(ids(pelica.worldFiles)).toEqual({
      'world/index.json': `${BASE}pelica/world/index.json`,
    });
    expect([pelica.vfxPath, pelica.battlePath]).toEqual(['pelica/vfx.json', undefined]);
    expect(sources[1].source.battlePath).toBe('laevat/battle.json');
  });
});

describe('readHGRPWeaponLibrary', () => {
  it('lists the weapons whose model is published, with their files', async () => {
    const fetchFn = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            weapons: {
              wpn_sword_0001: {
                type: 'sword',
                rarity: 6,
                name: { en: 'Sword', cn: '剑' },
                model: 'wpn_sword_01',
                signatureOf: [],
              },
              wpn_sword_0002: {
                type: 'sword',
                rarity: 4,
                name: { en: 'Gone', cn: '无' },
                model: 'wpn_sword_99',
                signatureOf: [],
              },
            },
          }),
        ),
    );
    const weapons = await readHGRPWeaponLibrary(assets(fetchFn as unknown as typeof fetch));
    expect(weapons.map((weapon) => weapon.id)).toEqual(['wpn_sword_0001']);
    expect(weapons[0]).toMatchObject({
      refined: undefined,
      effectsPath: '_weapons/wpn_sword_01/effects.json',
    });
    expect(ids(weapons[0].textures)).toEqual({
      'blade.png': `${BASE}_weapons/textures/blade.png`,
    });
    expect(hgrpWeaponAssetId(weapons[0], true)).toBe('hgrp_weapon_wpn_sword_01_refined');
  });
});
