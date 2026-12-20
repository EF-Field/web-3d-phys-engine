import { DropdownMenu, Theme } from '@radix-ui/themes';
import {
  Compass,
  EyeOff,
  Film,
  Focus,
  Info,
  Languages,
  RotateCcw,
  ScanFace,
  Settings,
  Sun,
  Users,
  Video,
  Camera,
  CloudSnow,
  UserCog,
} from 'lucide-react';
import { useState } from 'react';
import { CAMERA_VIEW_PRESETS } from '../../camera/views';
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
import {
  CameraMoveControl,
  MobileAdvice,
  MobileEmptyStage,
  MobileFrameReadout,
  MobileList,
  MobileRosterGrid,
  MobileStatus,
  MobileTransport,
  Notice,
  RoundButton,
  Sheet,
  UnhideButton,
  useMobileAdvice,
  useMobilePage,
  useNotice,
} from '../../workbench/mobile/MobileShell';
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
import { useLocale, useText, useWorkbench } from './hooks';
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
  const [notice, setNotice] = useNotice();
  const [advice, dismissAdvice] = useMobileAdvice();
  useMobilePage();
  const shortcutsOpen = useWorkbench((state) => state.shortcutsOpen);
  const aboutOpen = useWorkbench((state) => state.aboutOpen);
  const t = useMessages().mobile;
  const m = useMessages();
  const subjectId = useWorkbench((state) => state.subjectId);
  const playing = useWorkbench((state) => state.playback.playing);
  const speed = useWorkbench((state) => state.playback.speed);
  const staged = useWorkbench((state) =>
    state.characters.some((character) => character.onStage || character.loading),
  );
  const toggle = (id: SheetId) => setSheet((open) => (open === id ? undefined : id));
  const close = () => setSheet(undefined);

  return (
    <Theme appearance="dark" accentColor="amber" grayColor="slate" radius="medium" scaling="90%">
      <div className="hgrp-workbench hgrp-mobile">
        {bare ? (
          <UnhideButton onClick={() => setBare(false)} />
        ) : (
          <>
            <HGRPMobileStatus />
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
                  <CameraMoveControl />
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
            {subjectId && (
              <MobileTransport
                playing={playing}
                speed={speed}
                onPlaying={setPlaybackPlaying}
                onSpeed={setPlaybackSpeed}
              />
            )}
            {advice && !aboutOpen && !sheet ? (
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

function HGRPMobileStatus() {
  const subjectName = useWorkbench((state) => state.subjectName);
  const fpsVisible = useWorkbench((state) => state.layout.fpsVisible);
  const tx = useText();
  return (
    <MobileStatus
      name={subjectName ? tx(subjectName) : undefined}
      trailing={fpsVisible && <MobileFrameReadout />}
    />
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

function MobileRoster({ onPicked }: { onPicked: () => void }) {
  const characters = useWorkbench((state) => state.characters);
  const locale = useLocale();
  return (
    <MobileRosterGrid
      entries={characters.map((c) => ({
        id: c.assetId,
        name: c.name[locale],
        search: [c.name.en, c.name.zh, c.label],
        onStage: c.onStage,
        focused: c.focused,
        loading: c.loading,
        leading: <Portrait portrait={c.portrait} className="hgrp-mobile-roster-portrait" />,
      }))}
      onShow={(id) => {
        onPicked();
        void showCharacterAlone(id);
      }}
      onRemove={(id) => void toggleCharacterOnStage(id, false)}
    />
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
    <MobileList
      items={CAMERA_VIEW_PRESETS.map((view) => ({ id: view.id, label: tx(view.label) }))}
      onPick={(id) => applyCameraView(id)}
    />
  );
}

function MobileLooks() {
  const looks = useWorkbench((state) => state.looks);
  const activeLookId = useWorkbench((state) => state.activeLookId);
  const m = useMessages();
  const tx = useText();
  return (
    <MobileList
      items={looks.map((look) => ({
        id: look.id,
        label: look.builtin ? tx(look.label) : m.common.savedLook(tx(look.label)),
        active: look.id === activeLookId,
      }))}
      onPick={selectLookPreset}
    />
  );
}
