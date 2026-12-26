import fs from 'node:fs';
import path from 'node:path';
import { wardrobeItemId } from '@ecs/wardrobe/cooked';
import { hiddenBody } from '@ecs/wardrobe/outfit';
import { describe, expect, it } from 'vitest';
import type { WuwaPreset, WuwaWardrobeIndex } from '../../formats/preset';
import { followsWuwaBody, wuwaWardrobeCatalog, wuwaWardrobeItems } from '../wardrobe';

const u16 = (...values: number[]) =>
  btoa(String.fromCharCode(...values.flatMap((v) => [v & 255, v >> 8])));

describe('wuwa wardrobe', () => {
  it('reads a garment as an item of its kind', () => {
    const [stockings] = wuwaWardrobeItems('a', [
      {
        id: 'stockings',
        nodes: [
          { node: 'stockings', bodyTriangles: u16(5, 0xffff) },
          { node: 'foot', when: { ownShoes: true, skirt: false } },
        ],
        hides: btoa('\x03\x80'),
        replaces: ['undershorts'],
      },
    ]);
    expect(stockings).toMatchObject({ id: 'a/stockings', slot: 'stockings', source: 'a' });
    expect([...stockings.hides!]).toEqual([3, 128]);
    expect([...stockings.nodes[0].under!]).toEqual([5, 0xffff]);
    expect(stockings.nodes[1].when).toEqual({
      worn: { skirt: false },
      sameSource: { shoes: true },
    });
    expect(stockings.replaces).toEqual(['undershorts']);
  });

  it('follows the main skeleton alone', () => {
    expect(['Root', 'Bip001LFoot', 'Bone_Hair001_M'].map(followsWuwaBody)).toEqual([
      true,
      true,
      false,
    ]);
  });

  // The cooked set, where one is present with a body: the catalog names what each model brings,
  // and every item's tables are of the body's size
  const root = path.resolve(
    __dirname,
    '../../../../web-client',
    process.env.WUWA_ASSET_ROOT ?? 'assets/wuwa',
  );
  const read = <T>(file: string) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')) as T;
  const types = fs.existsSync(path.join(root, '_wardrobe'))
    ? fs.readdirSync(path.join(root, '_wardrobe'))
    : [];
  it.skipIf(types.length === 0)('matches the cooked wardrobes', () => {
    for (const type of types) {
      const body = read<WuwaPreset>(`${type}/preset.json`).body!;
      const index = read<WuwaWardrobeIndex>(`_wardrobe/${type}/index.json`);
      const catalog = wuwaWardrobeCatalog(index);
      expect(new Set(catalog.map(({ id }) => id)).size, type).toBe(catalog.length);
      for (const { id } of index.sources) {
        const preset = read<WuwaPreset>(`_wardrobe/${type}/${id}/preset.json`);
        const sections = new Set(preset.sections.map((section) => section.node));
        const items = wuwaWardrobeItems(id, preset.garments!);
        expect(items.map((item) => item.id).sort(), id).toEqual(
          catalog
            .filter((entry) => entry.source === id)
            .map((entry) => entry.id)
            .sort(),
        );
        expect(() => hiddenBody(body, items), id).not.toThrow();
        for (const item of items) {
          expect(item.id).toBe(wardrobeItemId(id, item.slot));
          for (const { node } of item.nodes) expect(sections.has(node), `${id} ${node}`).toBe(true);
        }
      }
    }
  });
});
