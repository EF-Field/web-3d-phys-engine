import { TextField } from '@radix-ui/themes';
import {
  ArrowDownToLine,
  ArrowUpToLine,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Eye,
  Loader2,
  Move,
  Pause,
  Play,
  Search,
  Smartphone,
  Users,
  X,
} from 'lucide-react';
import {
  type ComponentProps,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';
import { isMobileDevice } from '@ecs/utils/platform';
import { gpuTimingSettings } from '@renderer/frame/gpuTimings';
import { cameraViews } from '../../camera/views';
import { usePerformance } from '../../hgrp/components/hooks';
import { useMessages } from '../../hgrp/components/messages';

// `?layout=mobile` / `?layout=desktop` pick a workbench regardless of the device
export function usesMobileUI(): boolean {
  const layout = new URLSearchParams(location.search).get('layout');
  if (layout === 'mobile') return true;
  if (layout === 'desktop') return false;
  return isMobileDevice();
}

/** What a phone's page needs while a mobile workbench is up: no scroll, the figure framed low. */
export function useMobilePage(): void {
  useEffect(() => {
    const page = document.documentElement;
    page.classList.add('hgrp-mobile-page');
    // The status line and the rails cover the top of a phone screen: the figure sits lower
    cameraViews().setFramingLift(0.3);
    // iOS scrolls the page to keep a focused field above the keyboard, fixed body or not, and
    // can leave it scrolled once the keyboard goes, the canvas pushed up. Browser behaviour,
    // not ours: put the page back when a field lets go of focus.
    const settle = () => window.scrollTo(0, 0);
    document.addEventListener('focusout', settle);
    return () => {
      page.classList.remove('hgrp-mobile-page');
      cameraViews().setFramingLift(0);
      document.removeEventListener('focusout', settle);
    };
  }, []);
}

/** A line of text over the scene that goes away after two seconds. */
export function useNotice(): [string | undefined, (text: string | undefined) => void] {
  const [notice, setNotice] = useState<string>();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 2000);
    return () => clearTimeout(timer);
  }, [notice]);
  return [notice, setNotice];
}

export function Notice({ text }: { text: string | undefined }) {
  if (!text) return null;
  return (
    <div className="hgrp-mobile-notice hgrp-glass-panel" role="status">
      {text}
    </div>
  );
}

interface RoundButtonProps extends ComponentProps<'button'> {
  label: string;
  active?: boolean;
  small?: boolean;
}

// What is not its own goes to the button, so it can be the trigger of a menu
export function RoundButton({
  label,
  active,
  small,
  className,
  children,
  ...button
}: RoundButtonProps) {
  return (
    <button
      type="button"
      className={`hgrp-mobile-round${small ? ' hgrp-mobile-round--small' : ''}${active ? ' is-active' : ''}${className ? ` ${className}` : ''}`}
      aria-label={label}
      aria-pressed={active}
      {...button}
    >
      {children}
    </button>
  );
}

export function RailGroup({ children }: { children: ReactNode }) {
  return <div className="hgrp-mobile-rail-group">{children}</div>;
}

export function Rail({
  side,
  label,
  children,
}: {
  side: 'left' | 'right';
  label: string;
  children: ReactNode;
}) {
  return (
    <nav className={`hgrp-mobile-rail hgrp-mobile-rail--${side}`} aria-label={label}>
      {children}
    </nav>
  );
}

type CameraMove = 'forward' | 'back' | 'left' | 'right' | 'up' | 'down';

// Share of the orbit distance the target travels each second a button is held
const CAMERA_MOVE_SPEED = 0.6;

/** The unit step of a move for a camera at this azimuth: right and forward stay level. */
function cameraMoveStep(move: CameraMove, azimuth: number): [number, number, number] {
  const right: [number, number, number] = [Math.cos(azimuth), 0, -Math.sin(azimuth)];
  const forward: [number, number, number] = [-Math.sin(azimuth), 0, -Math.cos(azimuth)];
  switch (move) {
    case 'right':
      return right;
    case 'left':
      return [-right[0], 0, -right[2]];
    case 'forward':
      return forward;
    case 'back':
      return [-forward[0], 0, -forward[2]];
    case 'up':
      return [0, 1, 0];
    case 'down':
      return [0, -1, 0];
  }
}

/** One button of the pad: the orbit target keeps moving while it is held. */
function CameraMoveButton({
  move,
  label,
  children,
}: {
  move: CameraMove;
  label: string;
  children: ReactNode;
}) {
  const stop = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => stop.current?.(), []);
  const start = (event: ReactPointerEvent<HTMLButtonElement>) => {
    stop.current?.();
    event.currentTarget.setPointerCapture(event.pointerId);
    let last = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      const views = cameraViews();
      const goal = views.current();
      if (goal && views.isOrbiting()) {
        const travel = goal.distance * CAMERA_MOVE_SPEED * Math.min(0.05, (now - last) / 1000);
        const [x, y, z] = cameraMoveStep(move, goal.azimuth);
        views.setPose({
          target: [
            goal.target[0] + x * travel,
            goal.target[1] + y * travel,
            goal.target[2] + z * travel,
          ],
        });
      }
      last = now;
      frame = requestAnimationFrame(tick);
    });
    stop.current = () => {
      cancelAnimationFrame(frame);
      stop.current = undefined;
    };
  };
  return (
    <RoundButton
      small
      label={label}
      className="hgrp-mobile-move"
      onPointerDown={start}
      onPointerUp={() => stop.current?.()}
      onPointerCancel={() => stop.current?.()}
      onLostPointerCapture={() => stop.current?.()}
      onContextMenu={(event) => event.preventDefault()}
    >
      {children}
    </RoundButton>
  );
}

/**
 * Pans the orbit camera's target in camera space, a button at a time while it is held:
 * forward / back and left / right along the ground as the camera faces, up / down along the
 * world's vertical.
 */
export function CameraMovePad() {
  const t = useMessages().mobile.move;
  return (
    <div className="hgrp-mobile-move-pad hgrp-glass-panel" role="group" aria-label={t.pad}>
      <div className="hgrp-mobile-move-cross">
        <CameraMoveButton move="forward" label={t.forward}>
          <ChevronUp size={18} />
        </CameraMoveButton>
        <CameraMoveButton move="left" label={t.left}>
          <ChevronLeft size={18} />
        </CameraMoveButton>
        <CameraMoveButton move="right" label={t.right}>
          <ChevronRight size={18} />
        </CameraMoveButton>
        <CameraMoveButton move="back" label={t.back}>
          <ChevronDown size={18} />
        </CameraMoveButton>
      </div>
      <div className="hgrp-mobile-move-vertical">
        <CameraMoveButton move="up" label={t.up}>
          <ArrowUpToLine size={16} />
        </CameraMoveButton>
        <CameraMoveButton move="down" label={t.down}>
          <ArrowDownToLine size={16} />
        </CameraMoveButton>
      </div>
    </div>
  );
}

/** The camera group's button that raises the pad; the pad itself sits at the screen's bottom right. */
export function CameraMoveControl() {
  const [open, setOpen] = useState(false);
  const t = useMessages().mobile.move;
  return (
    <>
      <RoundButton small label={t.toggle} active={open} onClick={() => setOpen(!open)}>
        <Move size={16} />
      </RoundButton>
      {open && <CameraMovePad />}
    </>
  );
}

/** The button that brings the interface back once it is hidden. */
export function UnhideButton({ onClick }: { onClick(): void }) {
  const t = useMessages().mobile;
  return (
    <RoundButton className="hgrp-mobile-unhide" label={t.showUI} onClick={onClick}>
      <Eye size={18} />
    </RoundButton>
  );
}

export function MobileStatus({
  name,
  trailing,
}: {
  name: string | undefined;
  trailing?: ReactNode;
}) {
  const t = useMessages().mobile;
  return (
    <div className="hgrp-mobile-status">
      <span className="hgrp-mobile-status-name">{name || t.noSubject}</span>
      {trailing}
    </div>
  );
}

export function MobileEmptyStage({ onPick }: { onPick: () => void }) {
  const t = useMessages().mobile;
  return (
    <div className="hgrp-empty-stage" role="status">
      <div className="hgrp-empty-stage-card hgrp-glass-panel">
        <Users size={22} />
        <div className="hgrp-empty-stage-title">{t.emptyTitle}</div>
        <button
          type="button"
          className="hgrp-mobile-chip hgrp-mobile-chip--accent"
          onClick={onPick}
        >
          {t.pickCharacter}
        </button>
      </div>
    </div>
  );
}

// GPU pass timing resolves and maps a buffer every frame: on only while a reading of it shows
function useGpuTiming(): void {
  useEffect(() => {
    const timing = gpuTimingSettings.enabled;
    gpuTimingSettings.enabled = true;
    return () => {
      gpuTimingSettings.enabled = timing;
    };
  }, []);
}

/** The frame rate and the GPU's time for a frame, for the status line. */
export function MobileFrameReadout() {
  useGpuTiming();
  const fps = usePerformance((view) => view.fps);
  const gpuMs = usePerformance((view) => view.gpuMs);
  return (
    <span className="hgrp-mono">
      {fps} FPS{gpuMs !== undefined && ` · GPU ${gpuMs.toFixed(1)} ms`}
    </span>
  );
}

/** What each pass adds to the GPU's time for a frame, slowest first, and the size rendered at. */
export function MobilePassTimes() {
  useGpuTiming();
  const passes = usePerformance((view) => view.gpuPasses);
  const size = usePerformance((view) => view.renderSize);
  return (
    <div className="hgrp-mobile-pass-times hgrp-mono">
      <div>{size}</div>
      {passes.map(([name, ms]) => (
        <div key={name} className="hgrp-mobile-pass-time">
          <span>{name}</span>
          <span>{ms.toFixed(2)} ms</span>
        </div>
      ))}
    </div>
  );
}

const ADVICE_STORAGE_KEY = 'workbench.mobile-advice.v1';

function adviceSeen(): boolean {
  try {
    return localStorage.getItem(ADVICE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/** Whether the phone advice is still to be shown, and what puts it away for good. */
export function useMobileAdvice(): [boolean, () => void] {
  const [open, setOpen] = useState(() => !adviceSeen());
  const dismiss = () => {
    try {
      localStorage.setItem(ADVICE_STORAGE_KEY, '1');
    } catch {
      // storage unavailable: it shows again on the next visit
    }
    setOpen(false);
  };
  return [open, dismiss];
}

/**
 * What a phone's user is told once: the rendering can be turned down in the settings, and the
 * whole workbench is the desktop page's.
 */
export function MobileAdvice({
  onSettings,
  onDismiss,
}: {
  onSettings: () => void;
  onDismiss: () => void;
}) {
  const t = useMessages().mobile;
  return (
    <div className="hgrp-empty-stage" role="status">
      <div className="hgrp-empty-stage-card hgrp-glass-panel">
        <Smartphone size={22} />
        <div className="hgrp-mobile-advice">{t.advice}</div>
        <div className="hgrp-mobile-advice-actions">
          <button type="button" className="hgrp-mobile-chip" onClick={onSettings}>
            {t.adviceSettings}
          </button>
          <button
            type="button"
            className="hgrp-mobile-chip hgrp-mobile-chip--accent"
            onClick={onDismiss}
          >
            {t.adviceDismiss}
          </button>
        </div>
      </div>
    </div>
  );
}

const SPEEDS = [0.25, 0.5, 1, 1.5, 2] as const;

/** Play / pause, and the speed beside it: a tap on the speed opens the choices above it. */
export function MobileTransport({
  playing,
  speed,
  onPlaying,
  onSpeed,
}: {
  playing: boolean;
  speed: number;
  onPlaying(playing: boolean): void;
  onSpeed(speed: number): void;
}) {
  const [choosing, setChoosing] = useState(false);
  const m = useMessages();
  return (
    <div className="hgrp-mobile-transport">
      <RoundButton
        label={playing ? m.common.pause : m.common.play}
        active={playing}
        onClick={() => onPlaying(!playing)}
      >
        {playing ? <Pause size={18} /> : <Play size={18} />}
      </RoundButton>
      <div className="hgrp-mobile-speed">
        {choosing && (
          <RailGroup>
            {[...SPEEDS].reverse().map((option) => (
              <RoundButton
                key={option}
                small
                label={`${option}×`}
                active={option === speed}
                onClick={() => {
                  onSpeed(option);
                  setChoosing(false);
                }}
              >
                <span className="hgrp-mobile-speed-label">{option}×</span>
              </RoundButton>
            ))}
          </RailGroup>
        )}
        <RoundButton
          label={m.mobile.speed}
          active={choosing}
          onClick={() => setChoosing(!choosing)}
        >
          <span className="hgrp-mobile-speed-label">{speed}×</span>
        </RoundButton>
      </div>
    </div>
  );
}

interface SheetProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
}

// The heights a sheet rests at, as shares of the visible screen; dragged under the lowest, it
// closes. Full height stops under the status line, so the header stays reachable.
const SHEET_HALF = 0.45;
const SHEET_CLOSE = 0.25;
const SHEET_TOP_GAP = 56;

// `dvh` is the visible height: iOS Safari's `vh` is the height with its toolbars hidden,
// which puts the top of a full-height sheet under them
function sheetFull(): number {
  return 1 - SHEET_TOP_GAP / window.innerHeight;
}

/**
 * A sheet risen from the bottom: half the screen, dragged up by its header to nearly all of it,
 * down past a quarter to close.
 */
export function Sheet({ title, onClose, children }: SheetProps) {
  const t = useMessages().mobile;
  // SHEET_HALF, or 1 for full height
  const [share, setShare] = useState(SHEET_HALF);
  const [drag, setDrag] = useState<{ pointer: number; startY: number; startShare: number }>();
  const [dragShare, setDragShare] = useState<number>();
  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest('button')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({
      pointer: event.pointerId,
      startY: event.clientY,
      startShare: share === 1 ? sheetFull() : share,
    });
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    if (drag?.pointer !== event.pointerId) return;
    const moved = (drag.startY - event.clientY) / window.innerHeight;
    setDragShare(Math.min(sheetFull(), Math.max(0.1, drag.startShare + moved)));
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    if (drag?.pointer !== event.pointerId) return;
    const released = dragShare ?? share;
    setDrag(undefined);
    setDragShare(undefined);
    if (released < SHEET_CLOSE) {
      onClose();
      return;
    }
    setShare(released > (SHEET_HALF + sheetFull()) / 2 ? 1 : SHEET_HALF);
  };
  const height =
    dragShare !== undefined
      ? `${dragShare * 100}dvh`
      : share === 1
        ? `calc(100dvh - ${SHEET_TOP_GAP}px)`
        : `${share * 100}dvh`;
  return (
    <>
      <div className="hgrp-mobile-sheet-scrim" onClick={onClose} />
      <section
        className={`hgrp-mobile-sheet hgrp-glass-panel${drag ? ' is-dragging' : ''}`}
        style={{ height }}
        aria-label={title}
      >
        <header
          className="hgrp-mobile-sheet-header"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <span className="hgrp-mobile-sheet-handle" />
          <span className="hgrp-panel-title">{title}</span>
          <button
            type="button"
            className="hgrp-mobile-sheet-close"
            aria-label={t.close}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>
        <div className="hgrp-mobile-sheet-body">{children}</div>
      </section>
    </>
  );
}

/** One character of the roster sheet. */
export interface MobileRosterEntry {
  id: string;
  name: string;
  // What the filter matches against
  search: readonly string[];
  onStage: boolean;
  focused: boolean;
  loading: boolean;
  // Above the name (a portrait)
  leading?: ReactNode;
}

/** The characters as tiles under a filter; a tap puts one alone on stage, the corner × takes it off. */
export function MobileRosterGrid({
  entries,
  onShow,
  onRemove,
}: {
  entries: readonly MobileRosterEntry[];
  onShow(id: string): void;
  onRemove(id: string): void;
}) {
  const [query, setQuery] = useState('');
  const t = useMessages();
  const normalized = query.trim().toLowerCase();
  const filtered = normalized
    ? entries.filter((entry) =>
        [entry.name, ...entry.search].some((text) => text.toLowerCase().includes(normalized)),
      )
    : entries;
  return (
    <>
      <TextField.Root
        size="3"
        placeholder={t.roster.filter}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      >
        <TextField.Slot>
          <Search size={14} />
        </TextField.Slot>
      </TextField.Root>
      <div className="hgrp-mobile-roster">
        {filtered.map((entry) => (
          <div
            key={entry.id}
            className={`hgrp-mobile-roster-tile${entry.onStage ? ' on-stage' : ''}${entry.focused ? ' focused' : ''}`}
          >
            <button
              type="button"
              className="hgrp-mobile-roster-pick"
              onClick={() => onShow(entry.id)}
            >
              {entry.leading}
              <span className="hgrp-mobile-roster-name">{entry.name}</span>
              {entry.loading && <Loader2 size={14} className="hgrp-spin hgrp-mobile-roster-load" />}
            </button>
            {entry.onStage && !entry.loading && (
              <button
                type="button"
                className="hgrp-mobile-roster-remove"
                aria-label={t.mobile.remove(entry.name)}
                onClick={() => onRemove(entry.id)}
              >
                <X size={12} />
              </button>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

export interface MobileListItem {
  id: string;
  label: string;
  active?: boolean;
}

export function MobileList({
  items,
  onPick,
}: {
  items: readonly MobileListItem[];
  onPick(id: string): void;
}) {
  return (
    <div className="hgrp-mobile-list">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className={`hgrp-mobile-list-item${item.active ? ' is-active' : ''}`}
          onClick={() => onPick(item.id)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
