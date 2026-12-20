import { Theme } from '@radix-ui/themes';
import { setAboutOpen, setShortcutsOpen } from '../store';
import { AboutDialog } from './AboutDialog';
import { CaptureStatus } from './CaptureStatus';
import { CombatStatusBar } from './CombatStatusBar';
import { EmptyStageHint } from './EmptyStageHint';
import { InspectorDrawer } from './InspectorDrawer';
import { LoadToast } from './LoadProgress';
import { RosterPanel } from './RosterPanel';
import { ScreenshotButton } from './ScreenshotButton';
import { SequenceEditor } from './SequenceEditor';
import { SettingsDialog } from './SettingsDialog';
import { ShortcutsButton } from './ShortcutsButton';
import { ShortcutsDialog } from './ShortcutsDialog';
import { SquadBar } from './SquadBar';
import { StateMachinePanel } from './StateMachinePanel';
import { TopBar } from './TopBar';
import { TransportBar } from './TransportBar';
import { ViewportCorner } from '../../workbench/ViewportCorner';
import { hasStage } from '../cutscene';
import { CutsceneBar } from './CutsceneBar';
import { CutsceneClose } from './CutsceneClose';
import { useCutscenes, useEditor, useWorkbench } from './hooks';

export function WorkbenchApp() {
  const hidden = useWorkbench((state) => state.hidden);
  const controlling = useWorkbench((state) => state.control.controlled !== undefined);
  const shortcutsOpen = useWorkbench((state) => state.shortcutsOpen);
  const aboutOpen = useWorkbench((state) => state.aboutOpen);
  const inspectorOpen = useWorkbench((state) => state.layout.inspectorOpen);
  const fpsVisible = useWorkbench((state) => state.layout.fpsVisible);
  const editing = useEditor((state) => state.open);
  const staged = useCutscenes(hasStage);
  const cutsceneError = useCutscenes((state) => state.error !== '');

  // Unmounting rather than relying on the visibility CSS alone: popovers and dialogs portal
  // into <body>, outside the root that CSS hides
  if (hidden) {
    return null;
  }

  return (
    <Theme appearance="dark" accentColor="amber" grayColor="slate" radius="medium" scaling="90%">
      <div className="hgrp-workbench">
        <LoadToast />
        {/* A cutscene has the stage, and the picture, to itself */}
        {!staged && (
          <>
            <TopBar />
            <EmptyStageHint />
            <RosterPanel />
            <ViewportCorner inspectorOpen={inspectorOpen} fpsVisible={fpsVisible} />
            <InspectorDrawer />
            {/* Under control the graph plays what the keys ask for: the transport has nothing to
                drive, the state machine is what there is to see */}
            {controlling ? <StateMachinePanel /> : editing ? <SequenceEditor /> : <TransportBar />}
            {controlling && <CombatStatusBar />}
            <SquadBar />
          </>
        )}
        {staged && <CutsceneClose />}
        {(staged || cutsceneError) && <CutsceneBar />}
        {staged ? <ScreenshotButton /> : <ShortcutsButton />}
        <CaptureStatus />
        <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
        <AboutDialog open={aboutOpen} onOpenChange={setAboutOpen} />
        <SettingsDialog />
      </div>
    </Theme>
  );
}
