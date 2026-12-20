import { Command } from 'cmdk';
import { Search } from 'lucide-react';
import { useState } from 'react';
import { useStore } from 'zustand';
import { type WuwaControls, type WuwaSwapRow, wuwaStage } from '../../stages/wuwa';
import { useLocale, useText } from '../hgrp/components/hooks';

const TEXT = {
  search: { zh: '搜索换材质控制器…', en: 'Search material swaps…' },
  own: { zh: '原本材质', en: 'Own materials' },
  none: { zh: '这个角色没有换材质控制器', en: 'This character has no material swaps' },
  noMatch: { zh: '没有匹配项', en: 'No match' },
  noCharacter: { zh: '没有在场角色', en: 'No character on stage' },
  loading: { zh: '加载中', en: 'Loading' },
  keep: { zh: '不换回', en: 'kept' },
  inert: {
    zh: '没有一个槽能换：特效材质未 cook，或底层材质还画不了',
    en: 'No slot can swap: effect materials are not cooked, or their base is not drawn yet',
  },
  slots: {
    zh: (row: WuwaSwapRow) =>
      row.skipped > 0 ? `${row.slots - row.skipped}/${row.slots} 槽` : `${row.slots} 槽`,
    en: (row: WuwaSwapRow) =>
      row.skipped > 0 ? `${row.slots - row.skipped}/${row.slots} slots` : `${row.slots} slots`,
  },
};

// The controllers are UE asset names; their common prefix says nothing
const shortName = (controller: string) => controller.replace(/^DA_Fx_/, '');

/**
 * The material swaps of character `id`: picking one draws the character in its materials, the
 * first row puts its own back. A swap none of whose slots the family can swap (shared effect
 * materials, bases it does not draw) changes nothing and is greyed out.
 */
export function MaterialSwaps({ id, controls }: { id: string; controls: WuwaControls }) {
  const tx = useText();
  const locale = useLocale();
  const swaps = useStore(wuwaStage, (s) => s.swaps[id]);
  const [query, setQuery] = useState('');
  if (!id || !swaps) return <div className="hgrp-readout-pill">{tx(TEXT.noCharacter)}</div>;
  if (swaps.rows.length === 0) return <div className="hgrp-readout-pill">{tx(TEXT.none)}</div>;
  const report = (error: unknown) => console.error(`[wuwa] ${id}:`, error);
  const apply = (controller: string) => void controls.applySwap(id, controller).catch(report);
  const needle = query.trim().toLowerCase();
  const rows = swaps.rows.filter((row) => row.controller.toLowerCase().includes(needle));
  return (
    <Command shouldFilter={false} className="hgrp-entity-list">
      <div className="hgrp-cmdk-input-wrap">
        <Search size={14} />
        <Command.Input
          value={query}
          onValueChange={setQuery}
          className="hgrp-cmdk-input"
          placeholder={tx(TEXT.search)}
        />
      </div>
      <Command.List className="hgrp-cmdk-list">
        <Command.Empty className="hgrp-cmdk-empty">{tx(TEXT.noMatch)}</Command.Empty>
        {!needle && (
          <Command.Item
            value="(own)"
            className={`hgrp-cmdk-item${swaps.active === '' ? ' active' : ''}`}
            onSelect={() => apply('')}
          >
            <span className="hgrp-clip-trigger-name">{tx(TEXT.own)}</span>
          </Command.Item>
        )}
        {rows.map((row) => {
          const inert = row.skipped === row.slots;
          return (
            <Command.Item
              key={row.controller}
              value={row.controller}
              title={inert ? `${row.controller}\n${tx(TEXT.inert)}` : row.controller}
              disabled={inert}
              className={`hgrp-cmdk-item${swaps.active === row.controller ? ' active' : ''}`}
              onSelect={() => apply(row.controller)}
            >
              <span className="hgrp-clip-trigger-name">{shortName(row.controller)}</span>
              <span className="hgrp-cmdk-meta">
                {swaps.pending === row.controller && (
                  <span className="hgrp-cmdk-badge">{tx(TEXT.loading)}</span>
                )}
                <span className="hgrp-cmdk-badge">{row.dataType}</span>
                {row.keep && <span className="hgrp-cmdk-badge">{tx(TEXT.keep)}</span>}
                <span className="hgrp-mono">{TEXT.slots[locale](row)}</span>
              </span>
            </Command.Item>
          );
        })}
      </Command.List>
    </Command>
  );
}
