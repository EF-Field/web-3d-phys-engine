import { DropdownMenu, Theme } from '@radix-ui/themes';
import {
  Camera,
  Compass,
  EyeOff,
  Film,
  Focus,
  Languages,
  RotateCcw,
  ScanFace,
  Settings,
  Sun,
  UserCog,
  Users,
  Video,
} from 'lucide-react';
import { useState } from 'react';
import { useStore } from 'zustand';
import { type WuwaControls, wuwaPortrait, wuwaStage } from '../../stages/wuwa';
import { Portrait } from '../hgrp/components/Portrait';
import { wuwaCharacterName, wuwaSkinName } from '../../stages/wuwa/manifest';
import { CAMERA_VIEW_PRESETS, cameraViews } from '../camera/views';
import { LazyAccordion, ResetButton, SwitchField } from '../hgrp/components/ControlFields';
import { useText } from '../hgrp/components/hooks';
import { LanguageMenuContent } from '../hgrp/components/LanguageMenu';
import { useMessages } from '../hgrp/components/messages';
import { ShortcutsDialog } from '../hgrp/components/ShortcutsDialog';
import { ClipBrowser } from '../workbench/ClipBrowser';
import {
  LoadCard,
  LoadDetail,
  LoadStack,
  loadFraction,
  loadPhaseText,
} from '../workbench/LoadProgress';
import {
  MobileAdvice,
  MobileEmptyStage,
  MobileFrameReadout,
  MobilePassTimes,
  MobileList,
  MobileRosterGrid,
  MobileStatus,
  MobileTransport,
  CameraMoveControl,
  Notice,
  Rail,
  RailGroup,
  RoundButton,
  Sheet,
  UnhideButton,
  useMobileAdvice,
  useMobilePage,
  useNotice,
} from '../workbench/mobile/MobileShell';
import { resetPreferences } from '../hgrp/preferences';
import { DepthPrepassField, DisplayFields } from '../workbench/DisplayFields';
import { captureScene } from '../workbench/screenshot';
import { BackdropFields, EnvironmentFields, LightingFields } from '../workbench/sceneFields';
import { CharacterTab } from './CharacterTab';
import { wuwaLayout } from './WuwaApp';

type SheetId = 'roster' | 'character' | 'clips' | 'looks' | 'views' | 'settings';

/**
 * The wuwa workbench on a phone: the HGRP mobile layout (rails of round buttons, one sheet at a
 * time from the bottom) over the wuwa stage's store. What the set has no data for (weather,
 * look presets) is not here.
 */
export function WuwaMobileApp({ controls }: { controls: WuwaControls }) {
  const [sheet, setSheet] = useState<SheetId | undefined>();
  const [cameraOpen, setCameraOpen] = useState(false);
  const [bare, setBare] = useState(false);
  const [notice, setNotice] = useNotice();
  const [advice, dismissAdvice] = useMobileAdvice();
  useMobilePage();
  const m = useMessages();
  const t = m.mobile;
  const shortcutsOpen = useStore(wuwaLayout, (s) => s.shortcutsOpen);
  const fpsVisible = useStore(wuwaLayout, (s) => s.fpsVisible);
  const focused = useStore(wuwaStage, (s) => s.focused || s.onStage[0] || '');
  const staged = useStore(wuwaStage, (s) => s.onStage.length > 0 || s.loading.length > 0);
  const name = useStore(wuwaStage, (s) => {
    const entry = s.characters.find((character) => character.id === (s.focused || s.onStage[0]));
    return entry ? wuwaCharacterName(entry) : undefined;
  });
  const playback = useStore(wuwaStage, (s) => s.playback[focused]);
  const toggle = (id: SheetId) => setSheet((open) => (open === id ? undefined : id));
  const close = () => setSheet(undefined);
  const views = cameraViews;

  return (
    <Theme appearance="dark" accentColor="amber" grayColor="slate" radius="medium" scaling="90%">
      <div className="hgrp-workbench hgrp-mobile">
        {bare ? (
          <UnhideButton onClick={() => setBare(false)} />
        ) : (
          <>
            <MobileStatus name={name} trailing={fpsVisible && <MobileFrameReadout />} />
            <LoadToast />
            <Rail side="left" label={t.stageRail}>
              <RoundButton
                label={t.roster}
                active={sheet === 'roster'}
                onClick={() => toggle('roster')}
              >
                <Users size={18} />
              </RoundButton>
              {staged && (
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
            </Rail>
            <Rail side="right" label={t.viewRail}>
              <RoundButton
                label={t.camera}
                active={cameraOpen}
                onClick={() => setCameraOpen(!cameraOpen)}
              >
                <Video size={18} />
              </RoundButton>
              {cameraOpen && (
                <RailGroup>
                  <RoundButton small label={m.topBar.frameLabel} onClick={() => views().focus()}>
                    <Focus size={16} />
                  </RoundButton>
                  <RoundButton small label={m.topBar.faceLabel} onClick={() => views().face()}>
                    <ScanFace size={16} />
                  </RoundButton>
                  <RoundButton
                    small
                    label={m.topBar.resetCameraLabel}
                    onClick={() => views().reset()}
                  >
                    <RotateCcw size={16} />
                  </RoundButton>
                  <CameraMoveControl />
                  <RoundButton
                    small
                    label={t.views}
                    active={sheet === 'views'}
                    onClick={() => toggle('views')}
                  >
                    <Compass size={16} />
                  </RoundButton>
                </RailGroup>
              )}
              <RoundButton
                label={t.screenshot}
                onClick={() =>
                  void captureScene(`wuwa-${name || 'stage'}`, { share: true }).then((outcome) => {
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
              <RoundButton
                label={t.hideUI}
                onClick={() => {
                  close();
                  setBare(true);
                }}
              >
                <EyeOff size={18} />
              </RoundButton>
            </Rail>
            {playback && (
              <MobileTransport
                playing={playback.playing}
                speed={playback.speed}
                onPlaying={(playing) => controls.setPlayback(focused, { playing })}
                onSpeed={(speed) => controls.setPlayback(focused, { speed })}
              />
            )}
            {advice && !sheet ? (
              <MobileAdvice
                onSettings={() => {
                  dismissAdvice();
                  setSheet('settings');
                }}
                onDismiss={dismissAdvice}
              />
            ) : (
              !sheet && !staged && <MobileEmptyStage onPick={() => setSheet('roster')} />
            )}
            <Notice text={notice} />
            {sheet && (
              <Sheet key={sheet} title={t[sheet]} onClose={close}>
                {sheet === 'roster' && <Roster controls={controls} onPicked={close} />}
                {sheet === 'character' && <CharacterTab controls={controls} />}
                {sheet === 'clips' && (
                  <Clips controls={controls} focused={focused} onPicked={close} />
                )}
                {sheet === 'views' && <Views />}
                {sheet === 'looks' && <Looks />}
                {sheet === 'settings' && <DisplaySettings />}
              </Sheet>
            )}
          </>
        )}
        <ShortcutsDialog
          open={shortcutsOpen}
          onOpenChange={(open) => wuwaLayout.setState({ shortcutsOpen: open })}
        />
      </div>
    </Theme>
  );
}

function Roster({ controls, onPicked }: { controls: WuwaControls; onPicked: () => void }) {
  const characters = useStore(wuwaStage, (s) => s.characters);
  const onStage = useStore(wuwaStage, (s) => s.onStage);
  const loading = useStore(wuwaStage, (s) => s.loading);
  const focused = useStore(wuwaStage, (s) => s.focused);
  const report = (id: string) => (error: unknown) => console.error(`[wuwa] ${id}:`, error);
  return (
    <MobileRosterGrid
      entries={characters.map((entry) => ({
        id: entry.id,
        name: wuwaCharacterName(entry),
        search: [entry.id, wuwaSkinName(entry) ?? ''],
        onStage: onStage.includes(entry.id),
        focused: entry.id === focused,
        loading: loading.includes(entry.id),
        leading: (
          <Portrait portrait={wuwaPortrait(entry)} className="hgrp-mobile-roster-portrait" />
        ),
      }))}
      // One character at a time: a phone cannot hold two, so the others are unloaded first
      onShow={(id) => {
        onPicked();
        const others = onStage.filter((other) => other !== id);
        void Promise.all(others.map((other) => controls.setOnStage(other, false)))
          .then(() => controls.showCharacter(id))
          .catch(report(id));
      }}
      onRemove={(id) => void controls.setOnStage(id, false).catch(report(id))}
    />
  );
}

function Clips({
  controls,
  focused,
  onPicked,
}: {
  controls: WuwaControls;
  focused: string;
  onPicked: () => void;
}) {
  const clips = useStore(wuwaStage, (s) => s.clips[focused]);
  const playback = useStore(wuwaStage, (s) => s.playback[focused]);
  const m = useMessages();
  if (!focused || !playback) return <div className="hgrp-readout-pill">{m.mobile.noSubject}</div>;
  return (
    <div className="hgrp-mobile-clips">
      <ClipBrowser
        clips={clips ?? []}
        placeholder={m.clips.search(focused)}
        bindPose
        currentClip={playback.clip}
        onSelect={(name) => {
          void controls
            .playClip(focused, name)
            .catch((error) => console.error(`[wuwa] ${focused}:`, error));
          onPicked();
        }}
      />
    </div>
  );
}

function Views() {
  const tx = useText();
  return (
    <MobileList
      items={CAMERA_VIEW_PRESETS.map((view) => ({ id: view.id, label: tx(view.label) }))}
      onPick={(id) => cameraViews().preset(id)}
    />
  );
}

// The light, the sky and the backdrop: what the set's looks are made of
function Looks() {
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  const t = useMessages().stage;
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
          id: 'environment',
          title: t.environment,
          render: () => <EnvironmentFields onChange={bump} />,
        },
        { id: 'backdrop', title: t.backdrop, render: () => <BackdropFields onChange={bump} /> },
      ]}
    />
  );
}

// How densely and how often the scene is rendered
function DisplaySettings() {
  const t = useMessages();
  const fpsVisible = useStore(wuwaLayout, (s) => s.fpsVisible);
  return (
    <div className="hgrp-field-list">
      <DisplayFields />
      <p className="hgrp-settings-hint">{t.performance.pixelRatioHint}</p>
      <SwitchField
        label={t.settings.performancePanel}
        checked={fpsVisible}
        onCheckedChange={(visible) => wuwaLayout.setState({ fpsVisible: visible })}
      />
      {fpsVisible && <MobilePassTimes />}
      <DepthPrepassField />
      <ResetButton
        label={t.settings.reset}
        onClick={() => {
          resetPreferences('display');
          resetPreferences('passes');
        }}
      />
    </div>
  );
}

function LoadToast() {
  const loading = useStore(wuwaStage, (s) => s.loading);
  const progress = useStore(wuwaStage, (s) => s.progress);
  const t = useMessages().load;
  if (loading.length === 0) return null;
  return (
    <LoadStack>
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
    </LoadStack>
  );
}
