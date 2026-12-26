/**
 * A body dressed from a wardrobe: a complete body, items worn over it by slot, and what of the
 * body and of the items is drawn under an outfit. Nothing here knows a game or an entity: a set's
 * reader gives the body and the items, entities/wardrobe.ts draws what these functions answer.
 */
import type { BodyEnd } from './figure';

/** A complete body's triangles, numbered across the mesh nodes that draw it. */
export interface WardrobeBody {
  triangles: number;
  nodes: readonly {
    node: string;
    // What the node is of the body (skin, an undergarment): an item stands in for a region whole
    region: string;
    // Skin in the place of another node's, of this region and with its triangles in its order: only
    // what an item worn bares of it is drawn
    bare?: string;
    // Of a plain layer the body has on while unclothed: the slots whose items are worn in its
    // place. While one is worn the layer is not drawn, and the skin under it is where nothing
    // covers it
    wornUnder?: readonly string[];
    triangles: number;
    // The number of the node's first triangle among the body's
    firstTriangle: number;
  }[];
}

/** When a node of an item is drawn; every key named has to hold. */
export interface WardrobeCondition {
  // By slot: something is worn there (true) or nothing is (false)
  worn?: Readonly<Record<string, boolean>>;
  // By slot: what is worn there is (true) or is not (false) of this item's own source
  sameSource?: Readonly<Record<string, boolean>>;
  // By slot: what is worn there is of this source
  from?: Readonly<Record<string, string>>;
  // By slot: nothing is worn there, or what is is of none of these sources
  notFrom?: Readonly<Record<string, readonly string[]>>;
}

/** Triangles of a node, a bit each of its `count`. */
export interface TakenTriangles {
  count: number;
  bits: Uint8Array;
}

export interface WardrobeItemNode {
  node: string;
  when?: WardrobeCondition;
  // For each triangle of the node the body triangle it lies over (0xffff: none): the node is
  // hidden with the body where an item of another source hides the body
  under?: Uint16Array;
  // The node's triangles that are the item's, of a node several items are parts of; absent: all
  triangles?: Uint32Array;
}

/**
 * How a body stands in what it wears on its feet, against the stance its clips were made for:
 * bare feet stand flat where the body's own shoes had heels.
 */
export interface WardrobeStance {
  // The joint lowered, the body with it: the hips
  root: string;
  // How far, in the model's units; negative raises
  drop: number;
  // By joint: the turn (quaternion xyzw) its rotation takes in its own frame
  turns: Readonly<Record<string, readonly [number, number, number, number]>>;
}

/** A thing to wear: mesh nodes of the model it comes from (its source), worn in one slot. */
export interface WardrobeItem {
  id: string;
  slot: string;
  source: string;
  nodes: readonly WardrobeItemNode[];
  // A bit for each body triangle, low bit first: set where the item covers the body
  hides?: Uint8Array;
  // What it covers only together with others: as `hides`, while the condition holds
  hidesWith?: readonly { when: WardrobeCondition; hides: Uint8Array }[];
  // A bit for each body triangle: set where it bares the skin of a `bare` node
  bares?: Uint8Array;
  // Regions of the body the item draws for itself
  replaces?: readonly string[];
  // The stance of what it puts on the feet
  stance?: WardrobeStance;
  // It is body, in the place of the body it hides: it covers nothing that is worn
  body?: boolean;
  // The body's plain layers it is worn in the place of, by region, whatever its slot (tights
  // that are the pants as well)
  sheds?: readonly string[];
  // A head with the neck that joins it to the body whole: the body is not ended at its seam
  neck?: boolean;
  // A head the body goes up to: how it ends there, in the place of at the wearer's own
  seam?: BodyEnd;
  // What it takes of other sources' nodes while worn (of a face, the brow that stands out of a
  // hair made on another head): by source and node, a bit for each of the node's triangles
  takes?: Readonly<Record<string, Readonly<Record<string, TakenTriangles>>>>;
}

/** An item as a catalog lists it, before its source is loaded. */
export interface WardrobeEntry {
  id: string;
  slot: string;
  source: string;
  // The other slots it fills: a whole outfit leaves no room for a top
  occupies?: readonly string[];
}

/** What is worn: the item in each slot. A slot absent is empty. */
export type Outfit = Readonly<Record<string, string>>;

/**
 * `outfit` with `change` worn, by slot ('' empties the slot). An item put on takes off what is
 * worn in the slots it occupies and whatever occupies its own.
 */
export function changeOutfit(
  outfit: Outfit,
  catalog: readonly WardrobeEntry[],
  change: Readonly<Record<string, string>>,
): Outfit {
  const entries = new Map(catalog.map((entry) => [entry.id, entry]));
  const worn: Record<string, string> = { ...outfit };
  for (const [slot, id] of Object.entries(change)) {
    delete worn[slot];
    if (!id) continue;
    const occupies = new Set(entries.get(id)?.occupies);
    for (const [other, item] of Object.entries(worn)) {
      if (occupies.has(other) || entries.get(item)?.occupies?.includes(slot)) delete worn[other];
    }
    worn[slot] = id;
  }
  return worn;
}

/**
 * `outfit` with `change` worn (changeOutfit), and the sources its items come from: what has to be
 * on stage for it to be drawn.
 */
export function planOutfit(
  outfit: Outfit,
  catalog: readonly WardrobeEntry[],
  change: Readonly<Record<string, string>>,
): { outfit: Outfit; sources: Set<string> } {
  const worn = changeOutfit(outfit, catalog, change);
  const sourceOf = new Map(catalog.map((entry) => [entry.id, entry.source]));
  const sources = new Set<string>();
  for (const item of Object.values(worn)) {
    const source = sourceOf.get(item);
    if (source === undefined) throw new Error(`[wardrobe] the catalog has no item ${item}`);
    sources.add(source);
  }
  return { outfit: worn, sources };
}

/**
 * The change that wears the items of `catalog` among `items`, by slot: every slot of the catalog,
 * with what `unnamed` gives where `items` names nothing ('' empties it). Two items of one slot
 * throw.
 */
export function outfitOf(
  catalog: readonly WardrobeEntry[],
  items: readonly string[],
  unnamed: (slot: string) => string = () => '',
): Outfit {
  const named: Record<string, string> = {};
  for (const { id, slot } of catalog) {
    if (!items.includes(id)) continue;
    if (named[slot]) {
      throw new Error(`[wardrobe] ${named[slot]} and ${id} are worn in the same slot, ${slot}`);
    }
    named[slot] = id;
  }
  return Object.fromEntries(catalog.map(({ slot }) => [slot, named[slot] ?? unnamed(slot)]));
}

/** The items of `items` that `outfit` wears. */
export function wornItems(items: Iterable<WardrobeItem>, outfit: Outfit): WardrobeItem[] {
  return [...items].filter((item) => outfit[item.slot] === item.id);
}

// Whether a condition of `item`'s holds with everything in `worn` on
function conditionHolds(
  { source }: WardrobeItem,
  { worn: on, sameSource, from, notFrom }: WardrobeCondition,
  worn: readonly WardrobeItem[],
): boolean {
  const inSlot = (slot: string) => worn.find((other) => other.slot === slot);
  return (
    Object.entries(on ?? {}).every(([slot, wanted]) => (inSlot(slot) !== undefined) === wanted) &&
    Object.entries(sameSource ?? {}).every(
      ([slot, wanted]) => (inSlot(slot)?.source === source) === wanted,
    ) &&
    Object.entries(from ?? {}).every(([slot, wanted]) => inSlot(slot)?.source === wanted) &&
    Object.entries(notFrom ?? {}).every(
      ([slot, others]) => !others.includes(inSlot(slot)?.source ?? ''),
    )
  );
}

/** The nodes of `item` drawn with everything in `worn` on. */
export function drawnNodes(item: WardrobeItem, worn: readonly WardrobeItem[]): WardrobeItemNode[] {
  return item.nodes.filter(({ when }) => !when || conditionHolds(item, when, worn));
}

/** The body triangles `items` cover between them with everything in `worn` on, a bit each. */
export function hiddenBody(
  body: WardrobeBody,
  items: readonly WardrobeItem[],
  worn: readonly WardrobeItem[] = items,
): Uint8Array {
  const hidden = new Uint8Array(Math.ceil(body.triangles / 8));
  const hide = (id: string, hides: Uint8Array) => {
    if (hides.length < hidden.length) {
      throw new Error(
        `[wardrobe] item ${id} hides ${hides.length * 8} triangles of ${body.triangles}`,
      );
    }
    for (let i = 0; i < hidden.length; i++) hidden[i] |= hides[i];
  };
  for (const item of items) {
    if (item.hides) hide(item.id, item.hides);
    for (const { when, hides } of item.hidesWith ?? []) {
      if (conditionHolds(item, when, worn)) hide(item.id, hides);
    }
  }
  return hidden;
}

/**
 * The body triangles `items` lie over, a bit each: what they cover (hiddenBody) but for the places
 * of a plain layer they leave out for the skin under it, where something worn over the skin shows.
 */
export function coveredBody(
  body: WardrobeBody,
  items: readonly WardrobeItem[],
  worn: readonly WardrobeItem[],
): Uint8Array {
  const covered = new Uint8Array(Math.ceil(body.triangles / 8));
  for (const item of items) {
    const hides = hiddenBody(body, [item], worn);
    for (const { bare, triangles, firstTriangle } of body.nodes) {
      const plain = body.nodes.find(({ region }) => region === bare);
      if (!plain || !item.bares) continue;
      for (let i = 0; i < triangles; i++) {
        const at = plain.firstTriangle + i;
        if (isSet(item.bares, firstTriangle + i)) hides[at >> 3] &= ~(1 << (at & 7));
      }
    }
    hides.forEach((bits, i) => (covered[i] |= bits));
  }
  return covered;
}

/**
 * The items of `worn` that are drawn: all but a part of the body (`body`) in the place of a piece
 * of it another item draws for itself.
 */
export function shownItems(body: WardrobeBody, worn: readonly WardrobeItem[]): WardrobeItem[] {
  const replaced = new Set(worn.flatMap((item) => item.replaces ?? []));
  return worn.filter(({ body: isBody, hides }) => {
    if (!isBody || !hides) return true;
    return body.nodes.some(({ region, bare, triangles, firstTriangle }) => {
      if (bare || replaced.has(region)) return false;
      for (let t = firstTriangle; t < firstTriangle + triangles; t++)
        if (isSet(hides, t)) return true;
      return false;
    });
  });
}

/** The triangles of the body's `bare` nodes that `items` bare, a bit each. */
export function baredBody(body: WardrobeBody, items: readonly WardrobeItem[]): Uint8Array {
  const bared = new Uint8Array(Math.ceil(body.triangles / 8));
  for (const { bares } of items) bares?.forEach((bits, i) => (bared[i] |= bits));
  return bared;
}

/**
 * Takes off the body's plain layers that `worn` has an item in the place of (`wornUnder`): what
 * `hidden` leaves of such a layer is hidden, and the skin under it bared in `bared`.
 */
export function shedLayers(
  body: WardrobeBody,
  worn: readonly WardrobeItem[],
  hidden: Uint8Array,
  bared: Uint8Array,
): void {
  for (const { bare, triangles, firstTriangle } of body.nodes) {
    const plain = body.nodes.find(({ region }) => region === bare);
    const slots = plain?.wornUnder;
    if (!plain || !slots) continue;
    const inPlace = (item: WardrobeItem) =>
      !item.body && (slots.includes(item.slot) || item.sheds?.includes(plain.region) === true);
    if (!worn.some(inPlace)) continue;
    for (let i = 0; i < triangles; i++) {
      const [layer, skin] = [plain.firstTriangle + i, firstTriangle + i];
      if (isSet(hidden, layer)) continue;
      hidden[layer >> 3] |= 1 << (layer & 7);
      hidden[skin >> 3] &= ~(1 << (skin & 7));
      bared[skin >> 3] |= 1 << (skin & 7);
    }
  }
}

const isSet = (bits: Uint8Array, triangle: number) =>
  (bits[triangle >> 3] & (1 << (triangle & 7))) !== 0;

/**
 * What is drawn of each node of the body: its triangles left showing, in its own count, or
 * nothing for a node no triangle of which shows or whose region an item stands in for. `bared`:
 * what is drawn of its `bare` nodes (baredBody).
 */
export function bodyTriangles(
  body: WardrobeBody,
  hidden: Uint8Array,
  replaced: ReadonlySet<string>,
  bared: Uint8Array,
): Map<string, Uint32Array> {
  const drawn = new Map<string, Uint32Array>();
  for (const { node, region, bare, triangles, firstTriangle } of body.nodes) {
    if (replaced.has(region)) continue;
    const kept: number[] = [];
    for (let i = 0; i < triangles; i++) {
      const triangle = firstTriangle + i;
      if (!isSet(hidden, triangle) && (!bare || isSet(bared, triangle))) kept.push(i);
    }
    if (kept.length) drawn.set(node, Uint32Array.from(kept));
  }
  return drawn;
}

/**
 * The triangles of an item's node that are drawn: the item's own of it, left showing where
 * `hidden` covers the body under them and where nothing worn takes them (`taken`); undefined when all
 * of the node's are.
 */
export function nodeTriangles(
  { under, triangles }: WardrobeItemNode,
  hidden: Uint8Array | undefined,
  taken: readonly TakenTriangles[] = [],
): Uint32Array | undefined {
  const covered = under && hidden;
  if (!covered && taken.length === 0) return triangles;
  const shows = (i: number) =>
    !(covered && under[i] !== 0xffff && isSet(hidden, under[i])) &&
    !taken.some(({ bits }) => isSet(bits, i));
  if (triangles) return triangles.filter(shows);
  const count = under?.length ?? taken[0].count;
  const kept: number[] = [];
  for (let i = 0; i < count; i++) if (shows(i)) kept.push(i);
  return kept.length === count ? undefined : Uint32Array.from(kept);
}
