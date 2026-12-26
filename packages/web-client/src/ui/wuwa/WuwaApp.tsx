import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { ActiveCameraTag } from '@ecs/components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '@ecs/components/rendering/camera/Camera3DComponent';
import { CameraControlComponent } from '@ecs/components/rendering/camera/CameraControlComponent';
import type { World } from '@ecs/core/ecs/World';
import { Theme, Tooltip } from '@radix-ui/themes';
import { Gauge } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import {
  canToggleWuwaFirstPerson,
  toggleWuwaFirstPerson,
  type WuwaControls,
  wuwaOrbitViews,
  wuwaPortrait,
  wuwaStage,
} from '../../stages/wuwa';
import { Portrait } from '../hgrp/components/Portrait';
import { wuwaCharacterName, wuwaSkinName } from '../../stages/wuwa/manifest';
import { OrbitFields } from '../camera/OrbitFields';
import { ViewFields } from '../camera/ViewFields';
import { cameraViews } from '../camera/views';
import { LazyAccordion } from '../workbench/ControlFields';
import { useLocale, useText } from '../hgrp/components/hooks';
import { AboutDialog } from '../hgrp/components/AboutDialog';
import { WUWA_ABOUT } from './aboutText';
import { useMessages } from '../hgrp/components/messages';
import { ToggleIconButton } from '../hgrp/components/ToggleIconButton';
import { ShortcutsButton } from '../hgrp/components/ShortcutsButton';
import { ShortcutsDialog } from '../hgrp/components/ShortcutsDialog';
import { EntityInspector } from '../inspector/EntityInspector';
import { useFrameTick } from '../useFrameTick';
import {
  BackdropFields,
  BloomFields,
  EnvironmentFields,
  ImageFilterFields,
  LightingFields,
  PostFields,
} from '../workbench/sceneFields';
import { CameraTools } from '../workbench/CameraTools';
import { CharacterStrip } from '../workbench/CharacterStrip';
import { DepthPrepassField, DisplayFields } from '../workbench/DisplayFields';
import { ClipBrowser } from '../workbench/ClipBrowser';
import { EmptyStageHint } from '../workbench/EmptyStageHint';
import {
  LoadBar,
  BootCard,
  LoadCard,
  LoadDetail,
  LoadStack,
  ProgressBar,
  loadFraction,
  loadPhaseText,
  WardrobeLoadCards,
} from '../workbench/LoadProgress';
import { Inspector } from '../workbench/Inspector';
import { ViewPresetSelect } from '../workbench/PresetSelect';
import { RosterPanel } from '../workbench/Roster';
import { CalibrationFields } from './CalibrationFields';
import { CharacterTab } from './CharacterTab';
import { captureScene } from '../workbench/screenshot';
import { SiteCorner } from '../workbench/SiteCorner';
import { TopLine } from '../workbench/TopLine';
import { ViewportCorner } from '../workbench/ViewportCorner';
import { Transport } from '../workbench/Transport';

type InspectorTabId = 'stage' | 'character' | 'scene' | 'camera' | 'debug';

interface WuwaLayout {
  // The top line's tools; folded, its characters and the corner controls stay
  toolsOpen: boolean;
  rosterOpen: boolean;
  inspectorOpen: boolean;
  inspectorTab: InspectorTabId;
  transportOpen: boolean;
  fpsVisible: boolean;
  shortcutsOpen: boolean;
  // The notice opens by itself until a visitor has closed it once
  aboutOpen: boolean;
}

export const wuwaLayout = createStore<WuwaLayout>()(() => ({
  toolsOpen: true,
  rosterOpen: true,
  inspectorOpen: false,
  inspectorTab: 'stage',
  transportOpen: true,
  fpsVisible: false,
  shortcutsOpen: false,
  aboutOpen: !noticeAcknowledged(),
}));

const NOTICE_STORAGE_KEY = 'wuwa.notice-acknowledged.v1';

function noticeAcknowledged(): boolean {
  try {
    return localStorage.getItem(NOTICE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function setAboutOpen(open: boolean): void {
  if (!open) {
    try {
      localStorage.setItem(NOTICE_STORAGE_KEY, '1');
    } catch {
      // storage unavailable: the notice shows again next visit
    }
  }
  wuwaLayout.setState({ aboutOpen: open });
}

export function WuwaApp({ controls }: { controls: WuwaControls }) {
  const shortcutsOpen = useStore(wuwaLayout, (s) => s.shortcutsOpen);
  const aboutOpen = useStore(wuwaLayout, (s) => s.aboutOpen);
  const toolsOpen = useStore(wuwaLayout, (s) => s.toolsOpen);
  const inspectorOpen = useStore(wuwaLayout, (s) => s.inspectorOpen);
  const fpsVisible = useStore(wuwaLayout, (s) => s.fpsVisible);
  const locale = useLocale();
  return (
    <Theme appearance="dark" accentColor="amber" grayColor="slate" radius="medium" scaling="90%">
      <div className="hgrp-workbench">
        <LoadToast />
        <TopLine
          left={
            toolsOpen && (
              <div className="hgrp-topbar hgrp-glass-panel">
                <ViewPresetSelect onSelect={(id) => VIEWS().preset(id)} />
              </div>
            )
          }
          characters={<StageCharacters controls={controls} />}
          right={
            <>
              <WuwaCameraTools open={toolsOpen} />
              <WuwaSiteCorner />
            </>
          }
        />
        <EmptyHint />
        <Roster controls={controls} />
        <ViewportCorner inspectorOpen={inspectorOpen} fpsVisible={fpsVisible} />
        <WuwaInspector controls={controls} />
        <WuwaTransport controls={controls} />
        <AboutDialog open={aboutOpen} onOpenChange={setAboutOpen} text={WUWA_ABOUT[locale]} />
        <ShortcutsButton onOpen={() => wuwaLayout.setState({ shortcutsOpen: true })} />
        <ShortcutsDialog
          open={shortcutsOpen}
          onOpenChange={(open) => wuwaLayout.setState({ shortcutsOpen: open })}
        />
      </div>
    </Theme>
  );
}

function Roster({ controls }: { controls: WuwaControls }) {
  const open = useStore(wuwaLayout, (s) => s.rosterOpen);
  const characters = useStore(wuwaStage, (s) => s.characters);
  const onStage = useStore(wuwaStage, (s) => s.onStage);
  const loading = useStore(wuwaStage, (s) => s.loading);
  const progress = useStore(wuwaStage, (s) => s.progress);
  const focused = useStore(wuwaStage, (s) => s.focused);
  const report = (id: string) => (error: unknown) => console.error(`[wuwa] ${id}:`, error);
  return (
    <RosterPanel
      entries={characters.map((entry) => ({
        id: entry.id,
        name: wuwaCharacterName(entry),
        title: `${wuwaCharacterName(entry)} (${entry.id})`,
        search: [entry.id, wuwaCharacterName(entry), wuwaSkinName(entry) ?? ''],
        onStage: onStage.includes(entry.id),
        focused: entry.id === focused,
        loading: loading.includes(entry.id),
        leading: <Portrait portrait={wuwaPortrait(entry)} className="hgrp-roster-portrait" />,
        trailing:
          loading.includes(entry.id) &&
          (progress[entry.id] ? (
            <LoadBar progress={progress[entry.id]} />
          ) : (
            <ProgressBar value={undefined} />
          )),
      }))}
      open={open}
      onOpenChange={(rosterOpen) => wuwaLayout.setState({ rosterOpen })}
      onShow={(id) => void controls.showCharacter(id).catch(report(id))}
      onToggle={(id, next) => void controls.setOnStage(id, next).catch(report(id))}
    />
  );
}

function WuwaInspector({ controls }: { controls: WuwaControls }) {
  const { world } = controls;
  const open = useStore(wuwaLayout, (s) => s.inspectorOpen);
  const tab = useStore(wuwaLayout, (s) => s.inspectorTab);
  const m = useMessages();
  const t = m.inspector.tabs;
  if (!open) return null;
  return (
    <Inspector
      tabs={[
        { id: 'stage', label: t.stage, render: () => <StageTab /> },
        { id: 'character', label: t.character, render: () => <CharacterTab controls={controls} /> },
        { id: 'scene', label: t.scene, render: () => <SceneTab /> },
        { id: 'camera', label: t.camera, render: () => <CameraTab world={world} /> },
        {
          id: 'debug',
          label: t.debug,
          render: () => <EntityInspector world={world} text={m.scene} />,
        },
      ]}
      active={tab}
      onActiveChange={(inspectorTab) => wuwaLayout.setState({ inspectorTab })}
      onClose={() => wuwaLayout.setState({ inspectorOpen: false })}
    />
  );
}

function CameraTab({ world }: { world: World }) {
  // Dragging in the viewport moves the orbit: the fields follow it
  const bump = useFrameTick();
  const t = useMessages().camera;
  const tx = useText();
  const entity = world.getEntitiesWithComponents([ActiveCameraTag])[0];
  const control = entity?.tryGetComponent(CameraControlComponent);
  const camera = entity?.tryGetComponent(Camera3DComponent);
  const transform = entity?.tryGetComponent(Transform3DComponent);
  if (!control || !camera || !transform) {
    return <div className="hgrp-readout-pill">{t.noCamera}</div>;
  }
  return (
    <LazyAccordion
      sections={[
        {
          id: 'views',
          title: t.quickViews,
          defaultOpen: true,
          render: () => (
            <ViewFields views={cameraViews()} text={t} presetLabel={(view) => tx(view.label)} />
          ),
        },
        {
          id: 'orbit',
          title: t.orbit,
          defaultOpen: true,
          render: () => (
            <OrbitFields
              control={control}
              camera={camera}
              transform={transform}
              text={t}
              onChange={bump}
            />
          ),
        },
      ]}
    />
  );
}

// A view asked of the orbit camera takes it back from a character's eyes
const VIEWS = wuwaOrbitViews;

function StageCharacters({ controls }: { controls: WuwaControls }) {
  const characters = useStore(wuwaStage, (s) => s.characters);
  const onStage = useStore(wuwaStage, (s) => s.onStage);
  const loading = useStore(wuwaStage, (s) => s.loading);
  const current = useStore(wuwaStage, (s) => s.focused || s.onStage[0]);
  return (
    <CharacterStrip
      entries={characters
        .filter(({ id }) => onStage.includes(id) || loading.includes(id))
        .map((entry) => ({
          id: entry.id,
          name: wuwaCharacterName(entry),
          title: `${wuwaCharacterName(entry)} (${entry.id})`,
          portrait: wuwaPortrait(entry),
          loading: loading.includes(entry.id),
        }))}
      currentId={current}
      onSelect={controls.focus}
    />
  );
}

function WuwaCameraTools({ open }: { open: boolean }) {
  const locked = useCameraLocked();
  const firstPerson = useStore(wuwaStage, (s) => s.firstPerson);
  const hasSubject = useStore(wuwaStage, () => canToggleWuwaFirstPerson());
  return (
    <CameraTools
      open={open}
      onOpenChange={(toolsOpen) => wuwaLayout.setState({ toolsOpen })}
      onCollapseAll={() =>
        wuwaLayout.setState({
          toolsOpen: false,
          rosterOpen: false,
          transportOpen: false,
          inspectorOpen: false,
        })
      }
      locked={locked}
      onLockedChange={(next) => VIEWS().setLocked(next)}
      firstPerson={firstPerson}
      canFirstPerson={hasSubject}
      onFirstPerson={toggleWuwaFirstPerson}
      onFrame={() => VIEWS().focus()}
      onFace={() => VIEWS().face()}
      onReset={() => VIEWS().reset()}
      onScreenshot={() => void captureScene(`wuwa-${focusedName() || 'stage'}`)}
    />
  );
}

function focusedName(): string {
  const { characters, focused } = wuwaStage.getState();
  const entry = characters.find((character) => character.id === focused);
  return entry ? wuwaCharacterName(entry) : '';
}

function useCameraLocked(): boolean {
  const [locked, setLocked] = useState(() => VIEWS().isLocked());
  useEffect(() => VIEWS().onChange(() => setLocked(VIEWS().isLocked())), []);
  return locked;
}

/** The corner controls, with the performance readings' switch. */
function WuwaSiteCorner() {
  const m = useMessages();
  const inspectorOpen = useStore(wuwaLayout, (s) => s.inspectorOpen);
  const fpsVisible = useStore(wuwaLayout, (s) => s.fpsVisible);
  return (
    <SiteCorner
      settings={
        <Tooltip content={m.settings.performancePanel}>
          <ToggleIconButton
            size="1"
            pressed={fpsVisible}
            onClick={() => wuwaLayout.setState({ fpsVisible: !fpsVisible })}
            aria-label={m.settings.performancePanel}
          >
            <Gauge size={13} />
          </ToggleIconButton>
        </Tooltip>
      }
      inspectorOpen={inspectorOpen}
      onInspectorOpenChange={(open) => wuwaLayout.setState({ inspectorOpen: open })}
      onAbout={() => setAboutOpen(true)}
    />
  );
}

/** The picture: the light and the post chain. */
function StageTab() {
  const bump = useBump();
  const { stage: t, settings } = useMessages();
  const tx = useText();
  return (
    <LazyAccordion
      sections={[
        {
          id: 'lighting',
          title: t.lighting,
          defaultOpen: true,
          render: () => <LightingFields onChange={bump} />,
        },
        {
          id: 'calibration',
          title: tx({ zh: '卡通着色校准', en: 'Toon calibration' }),
          render: () => <CalibrationFields onChange={bump} />,
        },
        { id: 'post', title: t.post, render: () => <PostFields onChange={bump} /> },
        { id: 'image-filters', title: t.imageFilters, render: () => <ImageFilterFields /> },
        { id: 'bloom', title: t.bloom, render: () => <BloomFields onChange={bump} /> },
        { id: 'display', title: settings.performance, render: () => <DisplaySection /> },
      ]}
    />
  );
}

function DisplaySection() {
  return (
    <>
      <DisplayFields />
      <DepthPrepassField />
    </>
  );
}

/** What is around the character: the sky and its light, the backdrop. */
function SceneTab() {
  const bump = useBump();
  const t = useMessages().stage;
  return (
    <LazyAccordion
      sections={[
        {
          id: 'environment',
          title: t.environment,
          defaultOpen: true,
          render: () => <EnvironmentFields onChange={bump} />,
        },
        { id: 'backdrop', title: t.backdrop, render: () => <BackdropFields onChange={bump} /> },
      ]}
    />
  );
}

function useBump(): () => void {
  const [, setTick] = useState(0);
  return () => setTick((n) => n + 1);
}

/** The clip transport of the character the camera keys act on. */
function WuwaTransport({ controls }: { controls: WuwaControls }) {
  const focused = useStore(wuwaStage, (s) => s.focused || s.onStage[0] || '');
  const clips = useStore(wuwaStage, (s) => s.clips[focused]);
  const playback = useStore(wuwaStage, (s) => s.playback[focused]);
  const open = useStore(wuwaLayout, (s) => s.transportOpen);
  const m = useMessages();
  if (!focused || !playback) return null;
  const duration = clips?.find((clip) => clip.name === playback.clip)?.duration ?? 0;
  const report = (error: unknown) => console.error(`[wuwa] ${focused}:`, error);
  const usePlayhead = () => {
    useFrameTick();
    return controls.playhead(focused);
  };
  return (
    <Transport
      clip={playback.clip}
      playing={playback.playing}
      loop={playback.loop}
      duration={duration}
      open={open}
      onOpenChange={(transportOpen) => wuwaLayout.setState({ transportOpen })}
      onPlaying={(playing) => controls.setPlayback(focused, { playing })}
      onLoop={(loop) => controls.setPlayback(focused, { loop })}
      onSeek={(time) => controls.seek(focused, time)}
      speed={{
        value: playback.speed,
        onChange: (speed) => controls.setPlayback(focused, { speed }),
      }}
      usePlayhead={usePlayhead}
      clipPicker={(close) => (
        <ClipBrowser
          clips={clips ?? []}
          placeholder={m.clips.search(focused)}
          bindPose
          currentClip={playback.clip}
          onSelect={(name) => {
            void controls.playClip(focused, name).catch(report);
            close();
          }}
        />
      )}
    />
  );
}

// A load sweeps until the loader's first report of it
export function LoadToast() {
  const loading = useStore(wuwaStage, (s) => s.loading);
  const progress = useStore(wuwaStage, (s) => s.progress);
  const characters = useStore(wuwaStage, (s) => s.characters);
  const t = useMessages().load;
  return (
    <LoadStack>
      <BootCard />
      {loading.map((id) => {
        const load = progress[id];
        return (
          <LoadCard
            key={id}
            label={t.loading(id)}
            value={load && loadFraction(load)}
            details={load && <LoadDetail>{loadPhaseText(load, t)}</LoadDetail>}
          />
        );
      })}
      <WardrobeLoadCards
        nameOf={(id) => {
          const entry = characters.find((character) => character.id === id);
          return entry ? wuwaCharacterName(entry) : id;
        }}
      />
    </LoadStack>
  );
}

function EmptyHint() {
  const staged = useStore(wuwaStage, (s) => s.onStage.length > 0 || s.loading.length > 0);
  const rosterOpen = useStore(wuwaLayout, (s) => s.rosterOpen);
  if (staged) return null;
  return (
    <EmptyStageHint
      rosterOpen={rosterOpen}
      onOpenRoster={() => wuwaLayout.setState({ rosterOpen: true })}
    />
  );
}
