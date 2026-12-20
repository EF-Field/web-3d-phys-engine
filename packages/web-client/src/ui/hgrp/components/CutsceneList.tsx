import { ChevronDown, ChevronRight, Clapperboard, Loader2, Play } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import type { HGRPCutsceneRow } from '@hgrp/formats/cutscene';
import { lastCutscene, openCutscene } from '../cutscene';
import { cutsceneGroups, GACHA_GROUP } from '../cutsceneGroups';
import { gameText } from '../../i18n/text';
import { toggleCutsceneGroup } from '../store';
import { useCutscenes, useText, useWorkbench } from './hooks';
import { useMessages } from './messages';
import { Portrait } from './Portrait';

/**
 * What a cutscene is called: a performance, after the character who gives it; a scene of the story,
 * after the mission it plays in, and to tell the mission's scenes apart (`detail`) its code and, of
 * one made twice, the protagonist it is made for.
 */
function useCutsceneLabel(): (row: HGRPCutsceneRow) => { title: string; detail: string } {
  const characters = useWorkbench((state) => state.characters);
  const tx = useText();
  const { protagonist: versions } = useMessages().cutscene;
  return ({ name, code, kind, actors, protagonist, mission }) => {
    const actor = characters.find(({ label }) => label === actors[0]);
    if (kind === 'gacha' && actor) return { title: tx(actor.name), detail: '' };
    const place = code && name.endsWith(` ${code}`) ? name.slice(0, -code.length - 1) : name;
    const title = mission ? tx(gameText(mission.name)) : place;
    const told = [title === code ? undefined : code, protagonist && versions[protagonist]];
    return { title, detail: told.filter(Boolean).join(' · ') };
  };
}

/** The same in one line. */
export function useCutsceneName(): (row: HGRPCutsceneRow) => string {
  const labelOf = useCutsceneLabel();
  return (row) => {
    const { title, detail } = labelOf(row);
    return detail ? `${title} ${detail}` : title;
  };
}

/**
 * The set's cutscenes by chapter, the performances a group of their own, to play one. A group folds;
 * a search looks into the folded ones too. It opens on the one last played.
 */
export function CutsceneList({ query }: { query: string }) {
  const list = useCutscenes((state) => state.list);
  const opening = useCutscenes((state) => state.opening);
  const characters = useWorkbench((state) => state.characters);
  const folded = useWorkbench((state) => state.layout.foldedCutscenes);
  const nameOf = useCutsceneName();
  const labelOf = useCutsceneLabel();
  const tx = useText();
  const t = useMessages().cutscene;
  const last = useRef<HTMLButtonElement>(null);
  const portraits = useMemo(
    () => new Map(characters.map(({ label, portrait }) => [label, portrait])),
    [characters],
  );
  useEffect(() => {
    void last.current?.scrollIntoView({ block: 'center' });
  }, []);

  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matched = list.filter((row) => {
    const text =
      `${nameOf(row)} ${row.name} ${row.id} ${row.chapter?.name.cn ?? ''} ${row.chapter?.name.en ?? ''}`.toLowerCase();
    return terms.every((term) => text.includes(term));
  });
  const groups = cutsceneGroups(
    matched,
    characters.map(({ label }) => label),
  );
  return (
    <div className="hgrp-roster-list">
      {matched.length === 0 && <div className="hgrp-cmdk-empty">{t.noMatch}</div>}
      {groups.map(({ id, name, rows }) => {
        const open = terms.length > 0 || !folded.includes(id);
        return (
          <section key={id} className="hgrp-cutscene-group">
            <button
              type="button"
              className="hgrp-cutscene-group-head"
              aria-expanded={open}
              disabled={terms.length > 0}
              onClick={() => toggleCutsceneGroup(id)}
            >
              {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              <span className="hgrp-roster-name">
                {name ? tx(name) : id === GACHA_GROUP ? t.groups.gacha : t.groups.unfiled}
              </span>
              <span className="hgrp-cmdk-meta hgrp-mono">{rows.length}</span>
            </button>
            {open &&
              rows.map((row) => {
                const played = row.id === lastCutscene();
                const { title, detail } = labelOf(row);
                // Whoever of the roster plays in it; many are of a place or of enemies alone
                const portrait = row.actors.map((actor) => portraits.get(actor)).find(Boolean);
                return (
                  <button
                    key={row.id}
                    ref={played ? last : undefined}
                    type="button"
                    className={`hgrp-roster-item hgrp-cutscene-item on-stage${played ? ' focused' : ''}`}
                    onClick={() => openCutscene(row.id)}
                    aria-label={t.play(nameOf(row))}
                  >
                    {opening?.id === row.id ? (
                      <Loader2 size={12} className="hgrp-spin" />
                    ) : (
                      <Play size={12} className="hgrp-cutscene-play" />
                    )}
                    {portrait ? (
                      <Portrait portrait={portrait} className="hgrp-roster-portrait" />
                    ) : (
                      <span className="hgrp-cutscene-no-portrait" aria-hidden="true">
                        <Clapperboard size={12} />
                      </span>
                    )}
                    <span className="hgrp-cutscene-label">
                      <span className="hgrp-roster-name">{title}</span>
                      {detail && <span className="hgrp-cutscene-detail hgrp-mono">{detail}</span>}
                    </span>
                    <span className="hgrp-cmdk-meta hgrp-mono">{row.duration.toFixed(1)} s</span>
                  </button>
                );
              })}
          </section>
        );
      })}
    </div>
  );
}
