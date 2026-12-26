import { describe, expect, it } from 'vitest';
import {
  changeOutfit,
  baredBody,
  coveredBody,
  bodyTriangles,
  drawnNodes,
  hiddenBody,
  nodeTriangles,
  outfitOf,
  shownItems,
  type WardrobeBody,
  type WardrobeItem,
  wornItems,
} from '../outfit';

const bits = (...on: number[]) => {
  const out = new Uint8Array(2);
  for (const i of on) out[i >> 3] |= 1 << (i & 7);
  return out;
};

const body: WardrobeBody = {
  triangles: 12,
  nodes: [
    { node: 'up', region: 'skin', triangles: 5, firstTriangle: 0 },
    { node: 'down', region: 'skin', triangles: 5, firstTriangle: 5 },
    { node: 'under', region: 'undertop', triangles: 2, firstTriangle: 10 },
  ],
};

const item = (source: string, slot: string, rest: Partial<WardrobeItem> = {}): WardrobeItem => ({
  id: `${source}/${slot}`,
  slot,
  source,
  nodes: [{ node: slot }],
  ...rest,
});

const items = [
  item('a', 'top', { hides: bits(0, 1, 2), replaces: ['undertop'] }),
  item('a', 'shoes', { hides: bits(8, 9) }),
  item('a', 'stockings', {
    nodes: [
      { node: 'stockings', under: Uint16Array.of(5, 8, 0xffff, 9) },
      { node: 'stockings_foot', when: { sameSource: { shoes: true } } },
    ],
    hides: bits(5, 6),
  }),
  item('a', 'hair', {
    nodes: [{ node: 'hair' }, { node: 'scalp', when: { worn: { headwear: false } } }],
  }),
  item('b', 'shoes', { hides: bits(8) }),
  item('b', 'headwear'),
];
const byId = new Map(items.map((entry) => [entry.id, entry]));

describe('wardrobe outfit', () => {
  const nodes = (outfit: Record<string, string>, id: string) =>
    drawnNodes(byId.get(id)!, wornItems(items, outfit)).map(({ node }) => node);

  it('wears the item named in each slot', () => {
    expect(wornItems(items, { shoes: 'b/shoes', top: 'a/top' }).map(({ id }) => id)).toEqual([
      'a/top',
      'b/shoes',
    ]);
  });

  it('draws a node while its condition holds', () => {
    expect(nodes({ hair: 'a/hair' }, 'a/hair')).toEqual(['hair', 'scalp']);
    expect(nodes({ hair: 'a/hair', headwear: 'b/headwear' }, 'a/hair')).toEqual(['hair']);
    expect(nodes({ stockings: 'a/stockings', shoes: 'a/shoes' }, 'a/stockings')).toEqual([
      'stockings',
      'stockings_foot',
    ]);
    expect(nodes({ stockings: 'a/stockings', shoes: 'b/shoes' }, 'a/stockings')).toEqual([
      'stockings',
    ]);
    expect(nodes({ stockings: 'a/stockings' }, 'a/stockings')).toEqual(['stockings']);
  });

  it('leaves of the body what no item hides or stands in for', () => {
    const worn = wornItems(items, { top: 'a/top', shoes: 'a/shoes' });
    const drawn = bodyTriangles(
      body,
      hiddenBody(body, worn),
      new Set(['undertop']),
      new Uint8Array(2),
    );
    expect([...drawn.keys()]).toEqual(['up', 'down']);
    expect([...drawn.get('up')!]).toEqual([3, 4]);
    expect([...drawn.get('down')!]).toEqual([0, 1, 2]);
  });

  it('draws in the place of a plain layer only the skin an item bares', () => {
    const layered: WardrobeBody = {
      triangles: 14,
      nodes: [
        ...body.nodes,
        { node: 'bare', region: 'baretop', bare: 'undertop', triangles: 2, firstTriangle: 12 },
      ],
    };
    const none = new Uint8Array(2);
    const top = item('e', 'top', { bares: bits(13) });
    expect(bodyTriangles(layered, none, new Set(), baredBody(layered, [])).has('bare')).toBe(false);
    const drawn = bodyTriangles(layered, none, new Set(), baredBody(layered, [top]));
    expect([...drawn.get('bare')!]).toEqual([1]);
    // What it leaves out of the layer for that skin it does not cover
    const [plain] = layered.nodes.filter(({ region }) => region === 'undertop');
    const dress = item('e', 'top', {
      hides: bits(plain.firstTriangle, plain.firstTriangle + 1),
      bares: bits(13),
    });
    expect(coveredBody(layered, [dress], [dress])).toEqual(bits(plain.firstTriangle));
  });

  it('draws no part of a body another item is the whole of', () => {
    const feet = item('f', 'feet', { hides: bits(8, 9), body: true });
    const suit = item('b', 'outfit', { replaces: ['skin', 'undertop'] });
    expect(shownItems(body, [feet, byId.get('a/top')!]).map(({ slot }) => slot)).toEqual([
      'feet',
      'top',
    ]);
    expect(shownItems(body, [feet, suit]).map(({ slot }) => slot)).toEqual(['outfit']);
  });

  it('tells the source of what is worn in a slot', () => {
    const socks = item('a', 'stockings', {
      nodes: [
        { node: 'on_own', when: { notFrom: { feet: ['f', 'g'] } } },
        { node: 'on_f', when: { from: { feet: 'f' } } },
      ],
    });
    const drawn = (...others: WardrobeItem[]) =>
      drawnNodes(socks, [socks, ...others]).map(({ node }) => node);
    expect(drawn()).toEqual(['on_own']);
    expect(drawn(item('h', 'feet'))).toEqual(['on_own']);
    expect(drawn(item('f', 'feet'))).toEqual(['on_f']);
  });

  it('refuses a bitmap shorter than the body', () => {
    expect(() => hiddenBody(body, [item('c', 'top', { hides: new Uint8Array(1) })])).toThrow();
  });

  it('hides what items cover together only while both are worn', () => {
    const hidesWith = [{ when: { sameSource: { shoes: true } }, hides: bits(4) }];
    const top = item('d', 'top', { hides: bits(0), hidesWith });
    expect(hiddenBody(body, [top])).toEqual(bits(0));
    expect(hiddenBody(body, [top], [top, item('c', 'shoes')])).toEqual(bits(0));
    expect(hiddenBody(body, [top], [top, item('d', 'shoes')])).toEqual(bits(0, 4));
  });

  it('hides of a node what covers the body under it', () => {
    const shoes = hiddenBody(body, [byId.get('a/shoes')!]);
    expect([
      ...nodeTriangles({ node: 'sock', under: Uint16Array.of(5, 8, 0xffff, 9) }, shoes)!,
    ]).toEqual([0, 2]);
    expect(nodeTriangles({ node: 'sock', under: Uint16Array.of(5, 6) }, shoes)).toBeUndefined();
    const part = { node: 'hair', triangles: Uint32Array.of(1, 3) };
    expect([...nodeTriangles(part, shoes)!]).toEqual([1, 3]);
  });

  it('takes off what an item put on leaves no room for', () => {
    const catalog = [
      { id: 'a/top', slot: 'top', source: 'a' },
      { id: 'a/shoes', slot: 'shoes', source: 'a' },
      { id: 'b/outfit', slot: 'outfit', source: 'b', occupies: ['top', 'shoes'] },
    ];
    const own = { top: 'a/top', shoes: 'a/shoes' };
    expect(changeOutfit(own, catalog, { shoes: '' })).toEqual({ top: 'a/top' });
    expect(changeOutfit(own, catalog, { outfit: 'b/outfit' })).toEqual({ outfit: 'b/outfit' });
    expect(changeOutfit({ outfit: 'b/outfit' }, catalog, { top: 'a/top' })).toEqual({
      top: 'a/top',
    });
  });

  it('wears the items named, by slot, and what `unnamed` gives elsewhere', () => {
    const catalog = [
      { id: 'a/top', slot: 'top', source: 'a' },
      { id: 'b/top', slot: 'top', source: 'b' },
      { id: 'a/face', slot: 'face', source: 'a' },
      { id: 'a/shoes', slot: 'shoes', source: 'a' },
    ];
    expect(outfitOf(catalog, ['b/top'])).toStrictEqual({ top: 'b/top', face: '', shoes: '' });
    expect(
      outfitOf(catalog, ['a/shoes'], (slot) => (slot === 'face' ? 'a/face' : '')),
    ).toStrictEqual({ top: '', face: 'a/face', shoes: 'a/shoes' });
    expect(() => outfitOf(catalog, ['a/top', 'b/top'])).toThrow(/same slot, top/);
  });
});
