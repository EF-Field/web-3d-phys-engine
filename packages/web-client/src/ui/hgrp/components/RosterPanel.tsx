import { ToggleIconButton } from './ToggleIconButton';
import { IconButton, SegmentedControl, Tooltip } from '@radix-ui/themes';
import { Clapperboard, Swords, Users } from 'lucide-react';
import { CutsceneList } from './CutsceneList';
import { useLoads } from './LoadProgress';
import { LoadBar } from '../../workbench/LoadProgress';
import {
  openRoster,
  type RosterTabId,
  setRosterOpen,
  setRosterTab,
  showCharacter,
  toggleCharacterOnStage,
  toggleCharacterWeapon,
} from '../store';
import { Portrait } from './Portrait';
import { useMessages } from './messages';
import { useCutscenes, useLocale, useRosterCharacters, useWorkbench } from './hooks';
import { type RosterEntry, RosterPanel as Roster } from '../../workbench/Roster';

export function RosterPanel() {
  const characters = useRosterCharacters();
  const open = useWorkbench((state) => state.layout.rosterOpen);
  const controlling = useWorkbench((state) => state.control.controlled !== undefined);
  const loads = useLoads();
  const hasCutscenes = useCutscenes((state) => state.list.length > 0);
  const tab = useWorkbench((state) => state.layout.rosterTab);
  const listsCutscenes = hasCutscenes && tab === 'cutscenes';
  const m = useMessages();
  const t = m.roster;
  const locale = useLocale();
  const loadById = new Map(loads.map((load) => [load.assetId, load.progress]));

  // A name several folders share (a character's skins) is told apart by its folder
  const nameCounts = new Map<string, number>();
  for (const c of characters) nameCounts.set(c.name.en, (nameCounts.get(c.name.en) ?? 0) + 1);

  const entries: RosterEntry[] = characters.map((character) => {
    const name = character.name[locale];
    // The hover shows the name in the other language too
    const otherName = character.name[locale === 'zh' ? 'en' : 'zh'];
    const names = otherName === name ? name : `${name} ${otherName}`;
    const load = loadById.get(character.assetId);
    return {
      id: character.assetId,
      name,
      title: `${names} (${character.label})`,
      code: nameCounts.get(character.name.en)! > 1 ? character.label : undefined,
      search: [character.name.en, character.name.zh, character.label],
      onStage: character.onStage,
      focused: character.focused,
      loading: character.loading,
      leading: <Portrait portrait={character.portrait} className="hgrp-roster-portrait" />,
      trailing: (
        <>
          {character.onStage && character.hasWeapons && (
            <Tooltip content={character.weaponVisible ? t.hideWeapon : t.showWeapon}>
              <ToggleIconButton
                size="1"
                pressed={character.weaponVisible}
                color="amber"
                onClick={() => toggleCharacterWeapon(character.assetId)}
                aria-label={t.toggleWeapon(name)}
              >
                <Swords size={12} />
              </ToggleIconButton>
            </Tooltip>
          )}
          {load && <LoadBar progress={load} />}
        </>
      ),
    };
  });

  return (
    <Roster
      // A switch of list starts its filter afresh
      key={tab}
      entries={entries}
      // Under control the state machine panel takes the left edge; the roster folds to its pill
      open={open && !controlling}
      onOpenChange={(next) => (next ? openRoster('characters') : setRosterOpen(false))}
      onShow={(id) => void showCharacter(id)}
      onToggle={(id, onStage) => void toggleCharacterOnStage(id, onStage)}
      placeholder={listsCutscenes ? m.cutscene.search : undefined}
      list={listsCutscenes ? (query) => <CutsceneList query={query} /> : undefined}
      collapsedExtra={
        hasCutscenes && (
          <Tooltip content={m.cutscene.expand}>
            <IconButton
              size="1"
              variant="ghost"
              color="gray"
              onClick={() => openRoster('cutscenes')}
              aria-label={m.cutscene.expand}
            >
              <Clapperboard size={13} />
            </IconButton>
          </Tooltip>
        )
      }
      header={
        hasCutscenes ? (
          <SegmentedControl.Root
            size="1"
            value={tab}
            onValueChange={(value) => setRosterTab(value as RosterTabId)}
          >
            <SegmentedControl.Item value="characters">
              <span className="hgrp-panel-title">
                <Users size={13} /> {t.title}
              </span>
            </SegmentedControl.Item>
            <SegmentedControl.Item value="cutscenes">
              <span className="hgrp-panel-title">
                <Clapperboard size={13} /> {m.cutscene.title}
              </span>
            </SegmentedControl.Item>
          </SegmentedControl.Root>
        ) : undefined
      }
    />
  );
}
