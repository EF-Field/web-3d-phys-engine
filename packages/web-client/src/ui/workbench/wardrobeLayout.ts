// Apart from the component that shows it: the stage lays a wardrobe out too, and it loads no React

// The sections slots are listed in, head to foot
export const SECTIONS = {
  whole: { zh: '整体', en: 'Whole' },
  head: { zh: '头', en: 'Head' },
  upper: { zh: '上身', en: 'Upper body' },
  arms: { zh: '手臂', en: 'Arms' },
  lower: { zh: '下身', en: 'Lower body' },
  extras: { zh: '配饰与其他', en: 'Accessories and others' },
};
export type WardrobeSection = keyof typeof SECTIONS;
export const SECTION_IDS = Object.keys(SECTIONS) as WardrobeSection[];

/** The slots of each section in the order they are listed in. */
export type WardrobeSlots = Readonly<Partial<Record<WardrobeSection, readonly string[]>>>;

/** `slots` in the sections and the order of `layout`; one it does not name goes with the extras. */
export function layWardrobe(layout: WardrobeSlots, slots: Iterable<string>): WardrobeSlots {
  const present = new Set(slots);
  const laid = Object.fromEntries(
    SECTION_IDS.map((id) => [id, (layout[id] ?? []).filter((slot) => present.delete(slot))]),
  ) as Record<WardrobeSection, string[]>;
  laid.extras.push(...present);
  return laid;
}
