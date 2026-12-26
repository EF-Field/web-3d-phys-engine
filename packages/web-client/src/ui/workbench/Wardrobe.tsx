import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import type { Outfit, WardrobeEntry } from '@ecs/wardrobe/outfit';
import { SelectField } from './ControlFields';
import { useText } from '../hgrp/components/hooks';
import { SECTION_IDS, SECTIONS, type WardrobeSection, type WardrobeSlots } from './wardrobeLayout';

const TEXT = {
  whole: { zh: '整套', en: 'Whole outfit' },
  none: { zh: '不穿', en: 'None' },
  mixed: { zh: '混搭', en: 'Mixed' },
  loading: { zh: '加载中…', en: 'Loading…' },
};

// A select's value for nothing worn, and for items of several sources: no source is named so
const NONE = '';
const MIXED = '~';

// The sections folded away, kept while the panel that shows them comes and goes
const folded = new Set<WardrobeSection>();

export interface WardrobeFieldsProps {
  // The models items come from, in the order they are listed in, each with the name it is listed
  // by and the heading it is listed under; those of one group follow one another
  sources: readonly { id: string; label: string; group?: string }[];
  catalog: readonly WardrobeEntry[];
  outfit: Outfit;
  // What is put on where nothing was taken off before: the body's own clothes
  own?: Outfit;
  // Slots that a whole outfit changes only where its source has something for them, and that
  // taking everything off leaves as they are
  keptSlots?: readonly string[];
  // Slots worn under the clothes: kept as `keptSlots` are, but for what comes of a source whose
  // clothes are taken off or changed
  underSlots?: readonly string[];
  // Slots that are never empty: their rows have a choice and no switch
  filledSlots?: readonly string[];
  // Whether a source is listed in the row that picks everything of one; every source where not given
  isOutfit?: (source: string) => boolean;
  // What the row that picks everything of one source is called, where a slot has the usual name
  wholeName?: string;
  // Told of the rows that change the whole: how what they change differs
  wholeHint?: string;
  // A change of clothes is loading
  pending?: boolean;
  slots: WardrobeSlots;
  slotName: (slot: string) => string;
  // What an item is listed by in its slot; the name of its source where not given
  itemName?: (entry: WardrobeEntry) => string;
  // What an empty slot shows; the word for nothing worn where not given
  emptyName?: (slot: string) => string | undefined;
  // Wears the item given for each slot named; '' empties the slot
  onWear: (change: Record<string, string>) => void;
}

/**
 * What a body wears, the same in every workbench: a whole outfit of one source, where a source
 * brings items for several slots, then slot by slot in sections that fold. The switch of a row takes off what it names
 * and puts the same on again.
 */
export function WardrobeFields(props: WardrobeFieldsProps) {
  const {
    sources,
    catalog,
    outfit,
    own = {},
    wholeName,
    wholeHint,
    pending,
    slots: laid,
    slotName,
    itemName,
    emptyName,
    onWear,
    keptSlots = [],
    underSlots = [],
    filledSlots = [],
    isOutfit = () => true,
  } = props;
  const tx = useText();
  const slots = SECTION_IDS.flatMap((id) => laid[id] ?? []);
  // What was last worn in each slot, and before everything was taken off
  const [last, setLast] = useState<Outfit>({});
  const [lastWhole, setLastWhole] = useState<Outfit>();
  const wear = (change: Record<string, string>) => {
    setLast({ ...last, ...outfit });
    onWear(change);
  };
  const isKept = (slot: string) => keptSlots.includes(slot);
  const isUnder = (slot: string) => underSlots.includes(slot);
  const clothesOf = (of: Outfit) => Object.entries(of).filter(([slot]) => !isKept(slot));
  const worn = clothesOf(outfit).filter(([slot]) => !isUnder(slot));
  const itemsOf = (source: string) => catalog.filter((entry) => entry.source === source);
  const outfits = sources.filter(
    ({ id }) => isOutfit(id) && itemsOf(id).some(({ slot }) => !isKept(slot)),
  );
  const hasSets = outfits.some((source) => itemsOf(source.id).length > 1);
  const whole = outfits.find((source) => {
    const items = itemsOf(source.id);
    return (
      worn.every(([slot]) => items.some((item) => item.slot === slot)) &&
      items.every((item) => outfit[item.slot] === item.id)
    );
  });
  const dressed = worn.length > 0 || whole !== undefined;
  // Underwear goes with the outfit it came with
  const leaves = (slot: string) => {
    const sourceOf = new Map(catalog.map(({ id, source }) => [id, source]));
    const leaving = new Set(worn.map(([, item]) => sourceOf.get(item)));
    if (whole) leaving.add(whole.id);
    return outfit[slot] !== undefined && leaving.has(sourceOf.get(outfit[slot]));
  };
  const wearAll = (items: ReadonlyMap<string, string>) => {
    const changed = slots.filter(
      (slot) => items.has(slot) || (isUnder(slot) ? leaves(slot) : !isKept(slot)),
    );
    wear(Object.fromEntries(changed.map((slot) => [slot, items.get(slot) ?? ''])));
  };
  const wearSource = (source: string) =>
    wearAll(new Map(itemsOf(source).map((item) => [item.slot, item.id])));
  const toggleAll = (on: boolean) => {
    if (!on) {
      setLastWhole(outfit);
      wearAll(new Map());
      return;
    }
    const clothes = clothesOf(lastWhole ?? own);
    if (clothes.length > 0) wearAll(new Map(clothes));
    else wearSource(outfits.find((source) => itemsOf(source.id).length > 1)!.id);
  };
  const wholeRow = hasSets && (
    <SelectField
      label={wholeName ?? tx(TEXT.whole)}
      hint={wholeHint}
      value={whole?.id ?? (dressed ? MIXED : NONE)}
      placeholder={tx(TEXT.none)}
      options={[
        ...(whole || !dressed ? [] : [{ value: MIXED, label: tx(TEXT.mixed) }]),
        ...outfits.map(({ id, label, group }) => ({ value: id, label, group })),
      ]}
      onValueChange={(value) => {
        if (value !== MIXED) wearSource(value);
      }}
      toggle={{ checked: dressed, onCheckedChange: toggleAll }}
    />
  );
  const slotRow = (slot: string) => {
    const options = sources.flatMap(({ id, label, group }) =>
      itemsOf(id)
        .filter((entry) => entry.slot === slot)
        .map((entry) => ({ value: entry.id, label: itemName?.(entry) ?? label, group })),
    );
    return (
      <SelectField
        key={slot}
        label={slotName(slot)}
        hint={laid.whole?.includes(slot) ? wholeHint : undefined}
        value={outfit[slot] ?? NONE}
        placeholder={emptyName?.(slot) ?? tx(TEXT.none)}
        options={options}
        onValueChange={(item) => wear({ [slot]: item })}
        toggle={
          filledSlots.includes(slot)
            ? undefined
            : {
                checked: outfit[slot] !== undefined,
                onCheckedChange: (on) =>
                  wear({ [slot]: on ? (last[slot] ?? own[slot] ?? options[0].value) : '' }),
              }
        }
      />
    );
  };
  return (
    <div className="hgrp-section-stack">
      {pending && <div className="hgrp-readout-pill">{tx(TEXT.loading)}</div>}
      {SECTION_IDS.map((id) => {
        const listed = laid[id] ?? [];
        if (listed.length === 0 && !(id === 'whole' && hasSets)) return null;
        const filled = listed.filter((slot) => outfit[slot] !== undefined).length;
        return (
          <details
            key={id}
            className="hgrp-wardrobe-section"
            open={!folded.has(id)}
            onToggle={(event) => {
              if (event.currentTarget.open) folded.delete(id);
              else folded.add(id);
            }}
          >
            <summary>
              <ChevronRight size={12} />
              <span>{tx(SECTIONS[id])}</span>
              {id !== 'whole' && (
                <span className="hgrp-mono">
                  {filled}/{listed.length}
                </span>
              )}
            </summary>
            <div className="hgrp-section-stack">
              {id === 'whole' && wholeRow}
              {listed.map(slotRow)}
            </div>
          </details>
        );
      })}
    </div>
  );
}
