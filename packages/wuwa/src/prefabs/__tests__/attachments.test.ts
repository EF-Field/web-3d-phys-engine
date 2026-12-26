import fs from 'node:fs';
import path from 'node:path';
import { compileAnimGraph } from '@animation/graph/program';
import {
  wuwaFollowTracks,
  wuwaPlayedRows,
  wuwaPlaysClips,
  wuwaRestGraph,
} from '../attachmentClips';
import type { WuwaClipFile } from '../clips';
import { type AnimatedModel, restWorldMatrices, type RigNode } from '@animation/rig';
import { mat4, vec3 } from 'gl-matrix';
import { describe, expect, it, vi } from 'vitest';
import { type WuwaAttachment, type WuwaPreset, WUWA_PRESET_VERSION } from '../../formats/preset';
import { wuwaAttachmentPlace, wuwaReplacedSections } from '../attachments';
import { wuwaCarried } from '../fixedProps';
import { drawWuwaParts, wuwaDrawnNodes, wuwaParts } from '../parts';

const node = (
  name: string,
  children: number[] = [],
  translation: [number, number, number] = [0, 0, 0],
): RigNode => ({ name, translation, rotation: [0, 0, 0, 1], scale: [1, 1, 1], children });

// Root -> Bip001Head (1.6 m up) -> WeaponProp01 (0.1 m forward), then two section nodes
const model: AnimatedModel = {
  nodes: [
    node('Root', [1]),
    node('Bip001Head', [2], [0, 1.6, 0]),
    node('WeaponProp01', [], [0, 0, 0.1]),
    node('0_MI_Bangs'),
    node('1_MI_Face'),
  ],
  roots: [0, 3, 4],
  meshes: [{}, {}],
  instances: [
    { meshIndex: 0, node: 3 },
    { meshIndex: 1, node: 4 },
  ],
};

const preset: WuwaPreset = {
  schemaVersion: WUWA_PRESET_VERSION,
  character: 'Test',
  sections: [
    { index: 0, node: '0_MI_Bangs', passes: ['MI_Bangs'], castShadow: true },
    { index: 1, node: '1_MI_Face', passes: ['MI_Face'], castShadow: true },
  ],
  materials: {},
  sockets: [
    {
      name: 'MarkCase',
      bone: 'Bip001Head',
      translation: [0, 0.2, 0],
      rotation: [0, 0, 0, -1],
      scale: [1, 1, 1],
    },
  ],
  parts: [
    { id: 'Bangs', nodes: [{ node: '0_MI_Bangs' }], hideable: true },
    { id: 'Face', nodes: [{ node: '1_MI_Face' }], hideable: false },
  ],
};

const attachment = (fields: Partial<WuwaAttachment>): WuwaAttachment => ({
  id: 'weapon',
  kind: 'weapon',
  mesh: 'W',
  model: '_attachments/w/w.glb',
  preset: '_attachments/w/preset.json',
  skinned: false,
  shown: false,
  ...fields,
});

function worldOf(place: ReturnType<typeof wuwaAttachmentPlace>, sheathed = false): number[] {
  if (typeof place === 'string' || place.skinned) throw new Error(`no rigid place: ${place}`);
  const at = sheathed ? place.sheathed! : place.at;
  const node = at.node ?? -1;
  const world =
    node < 0 ? mat4.create() : restWorldMatrices(model).subarray(node * 16, node * 16 + 16);
  const matrix = mat4.multiply(mat4.create(), world, at.local);
  return [...mat4.getTranslation(vec3.create(), matrix)].map((v) => +v.toFixed(6));
}

describe('wuwaAttachmentPlace', () => {
  it('puts a socketed attachment at the bone times the socket transform', () => {
    const place = wuwaAttachmentPlace(
      preset,
      model,
      attachment({ socket: 'MarkCase', translation: [0, 0, 0.5] }),
    );
    expect(worldOf(place)).toEqual([0, 1.8, 0.5]);
  });

  it('puts a bone attachment on the bone, moved by its own transform', () => {
    const place = wuwaAttachmentPlace(
      preset,
      model,
      attachment({ bone: 'WeaponProp01', translation: [0.1, 0, 0] }),
    );
    expect(worldOf(place)).toEqual([0.1, 1.6, 0.1]);
  });

  it('puts one with neither on the carrier origin', () => {
    const place = wuwaAttachmentPlace(preset, model, attachment({ translation: [0, 1, 0] }));
    expect(worldOf(place)).toEqual([0, 1, 0]);
  });

  it('gives a weapon its drawn and sheathed places', () => {
    const place = wuwaAttachmentPlace(
      preset,
      model,
      attachment({
        bone: 'WeaponProp01',
        states: { drawn: { bone: 'WeaponProp01' }, sheathed: { bone: 'Bip001Head' } },
      }),
    );
    expect(worldOf(place)).toEqual([0, 1.6, 0.1]);
    expect(worldOf(place, true)).toEqual([0, 1.6, 0]);
  });

  it('places an effect prop by the clip that spawns it', () => {
    const place = wuwaAttachmentPlace(preset, model, {
      ...attachment({ kind: 'prop', bone: 'WeaponProp01' }),
      plays: [
        { clip: 'A', start: 0 },
        { clip: 'B', start: 0, translation: [0.5, 0, 0] },
      ],
    });
    if (typeof place === 'string' || place.skinned) throw new Error('no rigid place');
    expect(place.byClip?.map(({ tags, node }) => [tags, node])).toEqual([
      [['A'], 2],
      [['B'], 2],
    ]);
    expect([...mat4.getTranslation(vec3.create(), place.byClip![1].local)]).toEqual([0.5, 0, 0]);
  });

  it('places a skinned attachment at the carrier origin', () => {
    expect(wuwaAttachmentPlace(preset, model, attachment({ skinned: true }))).toEqual({
      skinned: true,
    });
  });

  it('says why an attachment has no place', () => {
    expect(wuwaAttachmentPlace(preset, model, attachment({ socket: 'Nope' }))).toBe(
      'no socket Nope',
    );
    expect(wuwaAttachmentPlace(preset, model, attachment({ bone: 'Nope' }))).toBe('no bone Nope');
  });
});

describe('wuwaReplacedSections', () => {
  it('names the sections an outfit mesh draws again', () => {
    const extra: WuwaPreset = {
      ...preset,
      sections: [
        { index: 0, node: '0_MI_Face__a', passes: ['MI_Face', 'OL_Face'], castShadow: true },
        { index: 1, node: '0_MI_Face__b', passes: ['MI_Face'], castShadow: true },
      ],
    };
    expect(wuwaReplacedSections(extra)).toEqual(['Face']);
  });
});

describe('wuwaParts', () => {
  it('finds the mesh instances of each part', () => {
    expect(wuwaParts(preset, model)).toEqual({
      parts: [
        { id: 'Bangs', hideable: true },
        { id: 'Face', hideable: false },
      ],
      nodes: [
        { node: '0_MI_Bangs', instances: [0], part: 'Bangs', when: undefined, section: 'Bangs' },
        { node: '1_MI_Face', instances: [1], part: 'Face', when: undefined, section: 'Face' },
      ],
    });
  });

  it('hides a part, and a section an outfit mesh draws in its place', () => {
    const parts = wuwaParts(preset, model);
    const render = { setInstanceVisible: vi.fn() };
    drawWuwaParts(render as never, parts, new Set(['Bangs']), new Set(['Face']));
    expect(render.setInstanceVisible.mock.calls).toEqual([
      [0, false],
      [1, false],
    ]);
  });

  // A model cut into parts: shoes over stockings over the leg, each opening with its fill
  it('draws a node while its part is on and its condition holds', () => {
    const node = (part: string | undefined, when?: Record<string, boolean>) => ({
      node: '',
      instances: [],
      part,
      when,
      section: 'Down',
    });
    const cut = {
      parts: ['shoes', 'stockings', 'hair'].map((id) => ({ id, hideable: true })),
      nodes: [
        node('shoes'),
        node('stockings', { shoes: false }),
        node(undefined, { shoes: false, stockings: false }),
        node(undefined, { shoes: false, stockings: true }),
        // A part the model does not have counts as off
        node(undefined, { bangs: false }),
        node('hair', { bangs: true }),
      ],
    };
    const drawn = (...hidden: string[]) => wuwaDrawnNodes(cut, new Set(hidden));
    expect(drawn()).toEqual([true, false, false, false, true, false]);
    expect(drawn('shoes')).toEqual([false, true, false, true, true, false]);
    expect(drawn('shoes', 'stockings')).toEqual([false, false, true, false, true, false]);
  });

  // The cooked set, where it is present: every part names a section of the preset. The folder is
  // the dev server's (WUWA_ASSET_ROOT, wuwaAssets.ts); a model of another contract version is
  // another checkout's
  const root = path.resolve(
    __dirname,
    '../../../../web-client',
    process.env.WUWA_ASSET_ROOT ?? 'assets/wuwa',
  );
  const versionOf = (id: string) =>
    (JSON.parse(fs.readFileSync(path.join(root, id, 'preset.json'), 'utf8')) as WuwaPreset)
      .schemaVersion;
  const cooked = fs.existsSync(root)
    ? fs
        .readdirSync(root)
        .filter((id) => !id.startsWith('_') && fs.existsSync(path.join(root, id, 'preset.json')))
        .filter((id) => versionOf(id) === WUWA_PRESET_VERSION)
    : [];
  it.skipIf(cooked.length === 0)('matches the cooked presets', () => {
    for (const id of cooked) {
      const read = JSON.parse(
        fs.readFileSync(path.join(root, id, 'preset.json'), 'utf8'),
      ) as WuwaPreset;
      const sections = new Set(read.sections.map((section) => section.node));
      expect(read.parts, id).toBeDefined();
      const drawn = [...(read.parts ?? []).flatMap((part) => part.nodes), ...(read.fills ?? [])];
      for (const { node, when } of drawn) {
        expect(sections.has(node), `${id} ${node}`).toBe(true);
        // A condition on a part the model lacks is allowed: that part counts as off
        for (const on of Object.values(when ?? {}))
          expect(typeof on, `${id} ${node}`).toBe('boolean');
      }
      // Every section is some part's or a fill, or nothing could switch it off
      expect(new Set(drawn.map(({ node }) => node)), id).toEqual(sections);
      const bones = new Set(read.sockets?.map((socket) => socket.bone));
      expect(bones.size, id).toBeGreaterThan(0);
      // Every attachment's files are in the set and its bones in the rig
      const glb = fs.readFileSync(path.join(root, id, `${id}.glb`));
      const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8')) as {
        nodes: { name: string }[];
      };
      const names = new Set(json.nodes.map((entry) => entry.name));
      const sockets = new Set(read.sockets?.map((socket) => socket.name));
      const index = path.join(root, id, 'clips/index.json');
      const clips = fs.existsSync(index)
        ? (JSON.parse(fs.readFileSync(index, 'utf8')) as { clips: { name: string }[] }).clips
        : [];
      for (const { id: prop, plays } of read.fixedProps ?? []) {
        for (const { clip } of plays ?? []) {
          expect(
            clips.some(({ name }) => name === clip),
            `${id} ${prop} ${clip}`,
          ).toBe(true);
        }
      }
      const carried = wuwaCarried(read);
      expect(new Set(carried.map((entry) => entry.id)).size, id).toBe(carried.length);
      for (const attachment of carried) {
        const label = `${id} ${attachment.id}`;
        expect(fs.existsSync(path.join(root, attachment.model)), label).toBe(true);
        expect(fs.existsSync(path.join(root, attachment.preset)), label).toBe(true);
        // What it plays of its own compiles, and its clips are in the set
        if (wuwaPlaysClips(attachment)) {
          const own = path.join(root, attachment.clips!);
          const { clips: rows } = JSON.parse(fs.readFileSync(own, 'utf8')) as {
            clips: WuwaClipFile[];
          };
          const rest = wuwaRestGraph(attachment, rows);
          if (rest) compileAnimGraph(rest);
          for (const { file } of wuwaPlayedRows(rows, rest, wuwaFollowTracks(attachment, rows))) {
            expect(fs.existsSync(path.join(path.dirname(own), file)), `${label} ${file}`).toBe(
              true,
            );
          }
        }
        for (const placement of [
          attachment,
          attachment.states?.drawn,
          attachment.states?.sheathed,
        ]) {
          if (placement?.bone)
            expect(names.has(placement.bone), `${label} ${placement.bone}`).toBe(true);
          if (placement?.socket) expect(sockets.has(placement.socket), label).toBe(true);
        }
      }
    }
  });
});
