import { DropdownMenu, TextField, Theme } from '@radix-ui/themes';
import { gpuTimingSettings } from '@renderer/frame/gpuTimings';
import {
  Compass,
  Eye,
  EyeOff,
  Film,
  Focus,
  Info,
  Languages,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  ScanFace,
  Search,
  Settings,
  Sun,
  Users,
  Video,
  X,
  Camera,
  CloudSnow,
  UserCog,
} from 'lucide-react';
import {
  type ComponentProps,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useEffect,
  useState,
} from 'react';
import { CAMERA_VIEW_PRESETS, cameraViews } from '../../camera/views';
import {
  applyCameraView,
  faceCameraSubject,
  frameCameraSubject,
  resetCameraView,
  selectLookPreset,
  selectSubjectClip,
  getStageDebugOptions,
  setAboutOpen,
  setPlaybackPlaying,
  setPlaybackSpeed,
  setShortcutsOpen,
  showCharacterAlone,
  captureScreenshot,
  toggleCharacterOnStage,
} from '../store';
import { AboutDialog } from './AboutDialog';
import { CharacterTab } from './CharacterTab';
import { ClipBrowser } from './ClipBrowser';
import { BorrowedClothSwitch } from './ClothFields';
import { LanguageMenuContent } from './LanguageMenu';
import { LoadToast } from './LoadProgress';
import { Portrait } from './Portrait';
import { SettingsBody } from './SettingsDialog';
import { ShortcutsDialog } from './ShortcutsDialog';
import { WeatherFields } from './WeatherFields';
import { useLocale, usePerformance, useText, useWorkbench } from './hooks';
import { useMessages } from './messages';

type SheetId = 'roster' | 'character' | 'clips' | 'looks' | 'environment' | 'views' | 'settings';

/**
 * The workbench on a phone: the scene takes the screen; round buttons on the left edge open
 * what is on stage (characters, motions, looks), those on the right how it is seen (camera,
 * screenshot, language, settings, about), one sheet at a time from the bottom. No inspector, timeline or
 * control mode; the stage state is the same store the desktop workbench reads.
 */
export function MobileWorkbenchApp() {
  const [sheet, setSheet] = useState<SheetId | undefined>();
  const [cameraOpen, setCameraOpen] = useState(false);
  const [bare, setBare] = useState(false);
  const [notice, setNotice] = useState<string>();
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
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 2000);
    return () => clearTimeout(timer);
  }, [notice]);
  const shortcutsOpen = useWorkbench((state) => state.shortcutsOpen);
  const aboutOpen = useWorkbench((state) => state.aboutOpen);
  const t = useMessages().mobile;
  const m = useMessages();
  const subjectId = useWorkbench((state) => state.subjectId);
  const toggle = (id: SheetId) => setSheet((open) => (open === id ? undefined : id));
  const close = () => setSheet(undefined);

  return (
    <Theme appearance="dark" accentColor="amber" grayColor="slate" radius="medium" scaling="90%">
      <div className="hgrp-workbench hgrp-mobile">
        {bare ? (
          <RoundButton
            className="hgrp-mobile-unhide"
            label={t.showUI}
            onClick={() => setBare(false)}
          >
            <Eye size={18} />
          </RoundButton>
        ) : (
          <>
            <MobileStatus />
            <LoadToast />
            <nav className="hgrp-mobile-rail hgrp-mobile-rail--left" aria-label={t.stageRail}>
              <RoundButton
                label={t.roster}
                active={sheet === 'roster'}
                onClick={() => toggle('roster')}
              >
                <Users size={18} />
              </RoundButton>
              {subjectId && (
                <RoundButton
                  label={t.character}
                  active={sheet === 'character'}
                  onClick={() => toggle('character')}
                >
                  <UserCog size={18} />
                </RoundButton>
              )}
              <RoundButton
                label={t.clips}
                active={sheet === 'clips'}
                onClick={() => toggle('clips')}
              >
                <Film size={18} />
              </RoundButton>
              <RoundButton
                label={t.looks}
                active={sheet === 'looks'}
                onClick={() => toggle('looks')}
              >
                <Sun size={18} />
              </RoundButton>
              <RoundButton
                label={t.environment}
                active={sheet === 'environment'}
                onClick={() => toggle('environment')}
              >
                <CloudSnow size={18} />
              </RoundButton>
            </nav>
            <nav className="hgrp-mobile-rail hgrp-mobile-rail--right" aria-label={t.viewRail}>
              <RoundButton
                label={t.camera}
                active={cameraOpen}
                onClick={() => setCameraOpen(!cameraOpen)}
              >
                <Video size={18} />
              </RoundButton>
              {cameraOpen && (
                <div className="hgrp-mobile-rail-group">
                  <RoundButton small label={m.topBar.frameLabel} onClick={frameCameraSubject}>
                    <Focus size={16} />
                  </RoundButton>
                  <RoundButton small label={m.topBar.faceLabel} onClick={faceCameraSubject}>
                    <ScanFace size={16} />
                  </RoundButton>
                  <RoundButton small label={m.topBar.resetCameraLabel} onClick={resetCameraView}>
                    <RotateCcw size={16} />
                  </RoundButton>
                  <RoundButton
                    small
                    label={t.views}
                    active={sheet === 'views'}
                    onClick={() => toggle('views')}
                  >
                    <Compass size={16} />
                  </RoundButton>
                </div>
              )}
              <RoundButton
                label={t.screenshot}
                onClick={() =>
                  void captureScreenshot({ share: true }).then((outcome) => {
                    if (outcome !== 'cancelled') setNotice(t.screenshotOutcome[outcome]);
                  })
                }
              >
                <Camera size={18} />
              </RoundButton>
              <DropdownMenu.Root>
                <DropdownMenu.Trigger>
                  <RoundButton label={m.common.language}>
                    <Languages size={18} />
                  </RoundButton>
                </DropdownMenu.Trigger>
                <LanguageMenuContent />
              </DropdownMenu.Root>
              <RoundButton
                label={t.settings}
                active={sheet === 'settings'}
                onClick={() => toggle('settings')}
              >
                <Settings size={18} />
              </RoundButton>
              <RoundButton label={m.corner.aboutLabel} onClick={() => setAboutOpen(true)}>
                <Info size={18} />
              </RoundButton>
              <RoundButton
                label={t.hideUI}
                onClick={() => {
                  close();
                  setBare(true);
                }}
              >
                <EyeOff size={18} />
              </RoundButton>
            </nav>
            <Transport />
            {!sheet && <MobileEmptyStage onPick={() => setSheet('roster')} />}
            {notice && (
              <div className="hgrp-mobile-notice hgrp-glass-panel" role="status">
                {notice}
              </div>
            )}
            {sheet && (
              <Sheet key={sheet} title={t[sheet]} onClose={close}>
                {sheet === 'roster' && <MobileRoster onPicked={close} />}
                {sheet === 'character' && <CharacterTab />}
                {sheet === 'environment' && <MobileEnvironment />}
                {sheet === 'clips' && <MobileClips onPicked={close} />}
                {sheet === 'views' && <MobileViews />}
                {sheet === 'looks' && <MobileLooks />}
                {sheet === 'settings' && <SettingsBody compact />}
              </Sheet>
            )}
          </>
        )}
        <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
        <AboutDialog open={aboutOpen} onOpenChange={setAboutOpen} />
      </div>
    </Theme>
  );
}

interface RoundButtonProps extends ComponentProps<'button'> {
  label: string;
  active?: boolean;
  small?: boolean;
}

// What is not its own goes to the button, so it can be the trigger of a menu
function RoundButton({ label, active, small, className, children, ...button }: RoundButtonProps) {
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

function MobileEmptyStage({ onPick }: { onPick: () => void }) {
  const staged = useWorkbench((state) =>
    state.characters.some((character) => character.onStage || character.loading),
  );
  const t = useMessages().mobile;
  if (staged) return null;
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

function MobileStatus() {
  const subjectName = useWorkbench((state) => state.subjectName);
  const fpsVisible = useWorkbench((state) => state.layout.fpsVisible);
  const tx = useText();
  const t = useMessages().mobile;
  return (
    <div className="hgrp-mobile-status">
      <span className="hgrp-mobile-status-name">{subjectName ? tx(subjectName) : t.noSubject}</span>
      {fpsVisible && <FrameReadout />}
    </div>
  );
}

function FrameReadout() {
  // GPU pass timing resolves and maps a buffer every frame: on only while the readout shows
  useEffect(() => {
    const timing = gpuTimingSettings.enabled;
    gpuTimingSettings.enabled = true;
    return () => {
      gpuTimingSettings.enabled = timing;
    };
  }, []);
  const fps = usePerformance((view) => view.fps);
  const gpuMs = usePerformance((view) => view.gpuMs);
  return (
    <span className="hgrp-mono">
      {fps} FPS{gpuMs !== undefined && ` · GPU ${gpuMs.toFixed(1)} ms`}
    </span>
  );
}

const SPEEDS = [0.25, 0.5, 1, 1.5, 2] as const;

// Play / pause, and the speed beside it: a tap on the speed opens the choices above it
function Transport() {
  const subjectId = useWorkbench((state) => state.subjectId);
  const playing = useWorkbench((state) => state.playback.playing);
  const speed = useWorkbench((state) => state.playback.speed);
  const [choosing, setChoosing] = useState(false);
  const m = useMessages();
  if (!subjectId) return null;
  return (
    <div className="hgrp-mobile-transport">
      <RoundButton
        label={playing ? m.common.pause : m.common.play}
        active={playing}
        onClick={() => setPlaybackPlaying(!playing)}
      >
        {playing ? <Pause size={18} /> : <Play size={18} />}
      </RoundButton>
      <div className="hgrp-mobile-speed">
        {choosing && (
          <div className="hgrp-mobile-rail-group">
            {[...SPEEDS].reverse().map((option) => (
              <RoundButton
                key={option}
                small
                label={`${option}×`}
                active={option === speed}
                onClick={() => {
                  setPlaybackSpeed(option);
                  setChoosing(false);
                }}
              >
                <span className="hgrp-mobile-speed-label">{option}×</span>
              </RoundButton>
            ))}
          </div>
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

// The weather and the wind; the air grid's simulation is beyond a phone
function MobileEnvironment() {
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  const opts = getStageDebugOptions();
  const weather = opts.weather();
  if (!weather) return null;
  return <WeatherFields weather={weather} wind={opts.wind()} onChange={bump} />;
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
function Sheet({ title, onClose, children }: SheetProps) {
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

function MobileRoster({ onPicked }: { onPicked: () => void }) {
  const [query, setQuery] = useState('');
  const characters = useWorkbench((state) => state.characters);
  const locale = useLocale();
  const t = useMessages();
  const normalized = query.trim().toLowerCase();
  const filtered = normalized
    ? characters.filter((c) =>
        [c.name.en, c.name.zh, c.label].some((text) => text.toLowerCase().includes(normalized)),
      )
    : characters;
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
        {filtered.map((character) => (
          <div
            key={character.assetId}
            className={`hgrp-mobile-roster-tile${character.onStage ? ' on-stage' : ''}${character.focused ? ' focused' : ''}`}
          >
            <button
              type="button"
              className="hgrp-mobile-roster-pick"
              onClick={() => {
                onPicked();
                void showCharacterAlone(character.assetId);
              }}
            >
              <Portrait portrait={character.portrait} className="hgrp-mobile-roster-portrait" />
              <span className="hgrp-mobile-roster-name">{character.name[locale]}</span>
              {character.loading && (
                <Loader2 size={14} className="hgrp-spin hgrp-mobile-roster-load" />
              )}
            </button>
            {character.onStage && !character.loading && (
              <button
                type="button"
                className="hgrp-mobile-roster-remove"
                aria-label={t.mobile.remove(character.name[locale])}
                onClick={() => void toggleCharacterOnStage(character.assetId, false)}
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

function MobileClips({ onPicked }: { onPicked: () => void }) {
  const subjectId = useWorkbench((state) => state.subjectId);
  const subjectName = useWorkbench((state) => state.subjectName);
  const clips = useWorkbench((state) => state.clips);
  const currentClip = useWorkbench((state) => state.playback.clip);
  const tx = useText();
  const t = useMessages().mobile;
  if (!subjectId) return <div className="hgrp-readout-pill">{t.noSubject}</div>;
  return (
    <div className="hgrp-mobile-clips">
      <BorrowedClothSwitch />
      <ClipBrowser
        clips={clips}
        subjectName={subjectName ? tx(subjectName) : ''}
        currentClip={currentClip}
        onSelect={(name) => {
          void selectSubjectClip(name);
          onPicked();
        }}
      />
    </div>
  );
}

function MobileViews() {
  const tx = useText();
  return (
    <div className="hgrp-mobile-list">
      {CAMERA_VIEW_PRESETS.map((view) => (
        <button
          key={view.id}
          type="button"
          className="hgrp-mobile-list-item"
          onClick={() => applyCameraView(view.id)}
        >
          {tx(view.label)}
        </button>
      ))}
    </div>
  );
}

function MobileLooks() {
  const looks = useWorkbench((state) => state.looks);
  const activeLookId = useWorkbench((state) => state.activeLookId);
  const m = useMessages();
  const tx = useText();
  return (
    <div className="hgrp-mobile-list">
      {looks.map((look) => (
        <button
          key={look.id}
          type="button"
          className={`hgrp-mobile-list-item${look.id === activeLookId ? ' is-active' : ''}`}
          onClick={() => selectLookPreset(look.id)}
        >
          {look.builtin ? tx(look.label) : m.common.savedLook(tx(look.label))}
        </button>
      ))}
    </div>
  );
}
