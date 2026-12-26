import { useStore } from 'zustand';
import { type WuwaControls, wuwaStage, type WuwaWardrobeState } from '../../stages/wuwa';
import { useText } from '../hgrp/components/hooks';
import { WardrobeFields } from '../workbench/Wardrobe';
import { layWardrobe, type WardrobeSlots } from '../workbench/wardrobeLayout';

const TEXT = {
  empty: { zh: '这个体型的衣柜是空的', en: 'This body type has no wardrobe' },
};

// Where each slot is listed, in order
const LAYOUT: WardrobeSlots = {
  head: ['face', 'hair', 'bangs', 'hair_ornaments', 'headwear', 'neckwear'],
  upper: ['underlayer', 'top'],
  arms: ['sleeves', 'gloves'],
  lower: ['bottoms', 'skirt', 'stockings', 'leg_accessory', 'shoes'],
  extras: ['cape', 'ribbons', 'accessories', 'mark'],
};

type Source = WuwaWardrobeState['sources'][number];

interface WardrobeProps {
  id: string;
  controls: WuwaControls;
  slotName: (slot: string) => string;
}

/** What a complete body wears: in each slot an item of its body type's catalog. */
export function Wardrobe({ id, controls, slotName }: WardrobeProps) {
  const wardrobe = useStore(wuwaStage, (s) => s.wardrobes[id]);
  const tx = useText();
  if (!wardrobe) return null;
  const { sources, catalog, outfit } = wardrobe;
  if (catalog.length === 0) return <div className="hgrp-readout-pill">{tx(TEXT.empty)}</div>;
  // An item is named by the model it comes from, as the roster names a character
  // (manifest.ts wuwaCharacterName)
  const sourceName = (source: Source) => {
    const name = source.name?.zh ?? source.name?.en ?? source.id;
    const skin = source.skin?.default === false ? source.skin.name : undefined;
    const look = skin?.zh ?? skin?.en;
    return look ? `${name} · ${look}` : name;
  };
  return (
    <WardrobeFields
      sources={sources.map((source) => ({ id: source.id, label: sourceName(source) }))}
      catalog={catalog}
      outfit={outfit}
      pending={wardrobe.pending}
      slots={layWardrobe(
        LAYOUT,
        catalog.map((entry) => entry.slot),
      )}
      slotName={slotName}
      onWear={(change) =>
        void controls
          .wear(id, change)
          .catch((error) => console.error(`[wuwa] ${id}: wardrobe`, error))
      }
    />
  );
}
