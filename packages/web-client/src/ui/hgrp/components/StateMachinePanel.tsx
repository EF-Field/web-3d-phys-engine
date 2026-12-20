import { Button, IconButton, Popover, Slider, Tooltip } from '@radix-ui/themes';
import {
  ChevronDown,
  ChevronUp,
  Eye,
  Film,
  Pause,
  Play,
  Repeat,
  Square,
  Video,
} from 'lucide-react';
import { useMemo } from 'react';
import type { ControlStateView } from '../controlState';
import {
  TIME_SCALES,
  playControlledClip,
  setClipLoops,
  setClipPickerOpen,
  stopControlledClip,
  toggleStateMachine,
  setTimeScale,
  toggleFirstPerson,
  toggleFreeCamera,
  toggleTimeStop,
} from '../store';
import { type Messages, useMessages } from './messages';
import { ClipBrowser } from './ClipBrowser';
import { ToggleIconButton } from './ToggleIconButton';
import { useControlState, useText, useWorkbench } from './hooks';

// The locomotion's states by what they do, in the order a move goes through them; a state
// matches the first group whose prefix it starts with. A skill's states are named by its id
// (chr_<number>_<character>_<skill>), shown by the skill part
type GroupId = keyof Messages['stateMachine']['groups'];

const GROUPS: readonly { id: GroupId; prefixes: readonly string[] }[] = [
  { id: 'stand', prefixes: ['idle', 'turn_'] },
  { id: 'start', prefixes: ['start_'] },
  { id: 'move', prefixes: ['move'] },
  { id: 'pivot', prefixes: ['pivot_'] },
  { id: 'stop', prefixes: ['stop_'] },
  { id: 'jump', prefixes: ['jump_', 'fall_'] },
  { id: 'land', prefixes: ['land_'] },
  {
    id: 'action',
    prefixes: ['chr_', 'attack_', 'skill', 'ultimate', 'combo_skill', 'dodge_', 'dash_'],
  },
];
const SKILL_ID = /^chr_\d+_[^_]+_/;

interface Group {
  id: GroupId;
  // One chip per state, a skill's parts (and their jump copies) folded into its first state
  states: { name: string; label: string; parts: string[] }[];
}

// A skill's later parts are `<skill>_<n>`, a part a jump enters `<skill>_<n>@jump`
// (ACTION_STATES.part)
const PART = /^(.+)_(\d+)(@jump)?$/;

function groupStates(states: readonly string[]): Group[] {
  const groups: Group[] = GROUPS.map(({ id }) => ({ id, states: [] }));
  const other: Group = { id: 'other', states: [] };
  const known = new Set(states);
  const partsOf = new Map<string, string[]>();
  for (const name of states) {
    const base = PART.exec(name)?.[1];
    const owner = base !== undefined && known.has(base) ? base : name;
    partsOf.set(owner, [...(partsOf.get(owner) ?? []), name]);
  }
  for (const [name, parts] of partsOf) {
    const index = GROUPS.findIndex(({ prefixes }) => prefixes.some((p) => name.startsWith(p)));
    const group = index < 0 ? other : groups[index];
    // Within its group a state goes by the rest of its name
    const prefix = index < 0 ? '' : GROUPS[index].prefixes.find((p) => name.startsWith(p))!;
    const rest =
      prefix === 'chr_'
        ? name.replace(SKILL_ID, '').replaceAll('_', ' ')
        : prefix.endsWith('_')
          ? name.slice(prefix.length).replaceAll('_', ' ')
          : name;
    group.states.push({ name, label: rest || name, parts });
  }
  return [...groups, other].filter((group) => group.states.length > 0);
}

function formatParam(type: string, value: number, t: Messages['stateMachine']): string {
  if (type !== 'float') return value ? t.on : t.off;
  return value.toFixed(2);
}

/**
 * Control mode's column on the left edge: the locomotion state machine as it plays, and under
 * it the time stop, while time is stopped the free camera, the first-person view, and how fast
 * time runs.
 */
export function StateMachinePanel() {
  const timeStopped = useWorkbench((state) => state.control.timeStopped);
  const freeCamera = useWorkbench((state) => state.control.freeCamera);
  const timeScale = useWorkbench((state) => state.control.timeScale);
  const scaleIndex = Math.max(
    0,
    TIME_SCALES.findIndex((scale) => scale >= timeScale),
  );
  const firstPerson = useControlState(selectFirstPerson) ?? false;
  const t = useMessages().stateMachine;
  return (
    <div className="hgrp-control-side">
      <StateMachineView />
      <div className="hgrp-time-panel hgrp-glass-panel">
        <div className="hgrp-time-controls">
          <Button
            size="1"
            variant="soft"
            color={timeStopped ? 'amber' : 'gray'}
            onClick={toggleTimeStop}
            aria-pressed={timeStopped}
          >
            {timeStopped ? <Play size={14} /> : <Pause size={14} />}
            {timeStopped ? t.resume : t.timeStop}
            <span className="hgrp-time-key">Z</span>
          </Button>
          <Button
            size="1"
            variant="soft"
            color={freeCamera ? 'amber' : 'gray'}
            onClick={toggleFreeCamera}
            disabled={!timeStopped}
            aria-pressed={freeCamera}
          >
            <Video size={14} />
            {freeCamera ? t.follow : t.freeCamera}
            <span className="hgrp-time-key">X</span>
          </Button>
        </div>
        <div className="hgrp-time-controls">
          <Button
            size="1"
            variant="soft"
            color={firstPerson ? 'amber' : 'gray'}
            onClick={toggleFirstPerson}
            disabled={freeCamera}
            aria-pressed={firstPerson}
          >
            <Eye size={14} />
            {t.firstPerson}
            <span className="hgrp-time-key">V</span>
          </Button>
        </div>
        <ClipControls />
        <div className="hgrp-time-scale">
          <span className="hgrp-time-scale-label">
            {t.timeScale}
            <span className="hgrp-time-scale-value hgrp-mono">{timeScale}×</span>
            <span className="hgrp-time-scale-keys" title={t.timeScaleKeys}>
              <kbd className="hgrp-kbd hgrp-kbd-small">[</kbd>
              <kbd className="hgrp-kbd hgrp-kbd-small">]</kbd>
            </span>
          </span>
          <Slider
            size="1"
            min={0}
            max={TIME_SCALES.length - 1}
            step={1}
            value={[scaleIndex]}
            onValueChange={([index]) => setTimeScale(TIME_SCALES[index])}
            aria-label={t.timeScale}
          />
        </div>
      </div>
    </div>
  );
}

// A clip for the character to play where it stands; a key that moves it or has it act ends it
function ClipControls() {
  const open = useWorkbench((state) => state.clipPickerOpen);
  const loops = useWorkbench((state) => state.clipLoops);
  const clips = useWorkbench((state) => state.clips);
  const name = useWorkbench((state) => state.control.controlled?.name);
  const played = useControlState(selectPlayed);
  const t = useMessages().stateMachine;
  const tx = useText();
  return (
    <div className="hgrp-time-controls">
      <Popover.Root open={open} onOpenChange={setClipPickerOpen}>
        <Popover.Trigger>
          <Button size="1" variant="soft" color={played ? 'amber' : 'gray'}>
            <Film size={14} />
            {t.playClip}
            <span className="hgrp-time-key">N</span>
          </Button>
        </Popover.Trigger>
        <Popover.Content
          className="hgrp-cmdk-popover hgrp-clip-browser-popover"
          side="right"
          align="end"
          sideOffset={8}
        >
          <ClipBrowser
            clips={clips}
            subjectName={name ? tx(name) : ''}
            currentClip=""
            onSelect={(clip) => {
              void playControlledClip(clip);
              setClipPickerOpen(false);
            }}
          />
        </Popover.Content>
      </Popover.Root>
      <Tooltip content={t.loopClip}>
        <ToggleIconButton
          size="1"
          color="amber"
          pressed={loops}
          onClick={() => setClipLoops(!loops)}
          aria-label={t.loopClip}
        >
          <Repeat size={13} />
        </ToggleIconButton>
      </Tooltip>
      <Tooltip content={t.stopClip}>
        <IconButton
          size="1"
          variant="soft"
          color="gray"
          disabled={!played}
          onClick={stopControlledClip}
          aria-label={t.stopClip}
        >
          <Square size={12} />
        </IconButton>
      </Tooltip>
    </div>
  );
}

type View = ControlStateView | undefined;
const selectControlled = (view: View) => view !== undefined;
const selectCurrent = (view: View) => view?.current;
const selectElapsed = (view: View) => view?.elapsed;
const selectFading = (view: View) => view?.fading;
const selectClip = (view: View) => view?.clip;
const selectPlayed = (view: View) => view?.played;
const selectClipTime = (view: View) => view?.clipTime;
const selectStates = (view: View) => view?.states;
const selectFirstPerson = (view: View) => view?.firstPerson;
const selectParams = (view: View) => view?.params;

// Each part below selects what it shows, so a sample wakes only the parts it moved: the clocks
// every sample, the chips when the state or a crossfade changes, the params when one is set.
// Folded, only the line with the playing state stays
function StateMachineView() {
  const open = useWorkbench((state) => state.layout.stateMachineOpen);
  const t = useMessages().stateMachine;
  if (!useControlState(selectControlled)) return null;
  return (
    <aside className="hgrp-statemachine hgrp-glass-panel">
      <div className="hgrp-statemachine-head">
        <NowLine />
        <Tooltip content={open ? t.collapse : t.expand}>
          <IconButton
            size="1"
            variant="ghost"
            color="gray"
            onClick={toggleStateMachine}
            aria-label={open ? t.collapse : t.expand}
            aria-expanded={open}
          >
            {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </IconButton>
        </Tooltip>
      </div>
      {open && (
        <>
          <ClipLine />
          <StateChips />
          <ParamList />
        </>
      )}
    </aside>
  );
}

function NowLine() {
  const current = useControlState(selectCurrent);
  const elapsed = useControlState(selectElapsed) ?? 0;
  const fading = useControlState(selectFading);
  const played = useControlState(selectPlayed);
  const t = useMessages().stateMachine;
  if (played) {
    return (
      <div className="hgrp-statemachine-now hgrp-mono" title={played}>
        <span className="hgrp-statemachine-muted">{t.playedClip}</span>
        <span className="hgrp-statemachine-current">{played}</span>
      </div>
    );
  }
  return (
    <div className="hgrp-statemachine-now hgrp-mono">
      <span className="hgrp-statemachine-current">{current}</span>
      <span className="hgrp-statemachine-muted">{elapsed.toFixed(2)}s</span>
      {fading && (
        <span className="hgrp-statemachine-muted">
          ← {fading.from ?? t.blend} {Math.round(fading.progress * 100)}%
        </span>
      )}
    </div>
  );
}

function ClipLine() {
  const clip = useControlState(selectClip);
  const clipTime = useControlState(selectClipTime) ?? 0;
  return (
    <div className="hgrp-statemachine-clip hgrp-mono hgrp-statemachine-muted" title={clip}>
      {clip ?? '—'} @ {clipTime.toFixed(2)}s
    </div>
  );
}

function StateChips() {
  const states = useControlState(selectStates);
  const currentState = useControlState(selectCurrent) ?? '';
  const fading = useControlState(selectFading);
  const t = useMessages().stateMachine;
  const groups = useMemo(() => (states ? groupStates(states) : []), [states]);
  return groups.map((group) => (
    <div key={group.id} className="hgrp-statemachine-group">
      <span className="hgrp-statemachine-group-title">{t.groups[group.id]}</span>
      <div className="hgrp-statemachine-chips">
        {group.states.map(({ name, label, parts }) => {
          const current = parts.includes(currentState);
          const fadingOut = !current && fading?.from !== undefined && parts.includes(fading.from);
          const part = current && parts.length > 1 ? parts.indexOf(currentState) : -1;
          return (
            <span
              key={name}
              className="hgrp-statemachine-chip hgrp-mono"
              data-current={current || undefined}
              data-fading={fadingOut || undefined}
              title={parts.join('\n')}
              style={fadingOut ? { opacity: 1 - 0.6 * fading.progress } : undefined}
            >
              {label}
              {part > 0 && (
                <span className="hgrp-statemachine-muted">
                  {' '}
                  {currentState.slice(name.length + 1)}
                </span>
              )}
            </span>
          );
        })}
      </div>
    </div>
  ));
}

function ParamList() {
  const params = useControlState(selectParams);
  const t = useMessages().stateMachine;
  if (!params) return null;
  return (
    <div className="hgrp-statemachine-params hgrp-mono">
      {params.map(({ name, type, value }) => (
        <span key={name} className="hgrp-statemachine-param">
          <span className="hgrp-statemachine-muted">{name}</span>
          {formatParam(type, value, t)}
        </span>
      ))}
    </div>
  );
}
