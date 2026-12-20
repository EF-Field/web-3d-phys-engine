import { Sun } from 'lucide-react';
import { CameraTools } from '../../workbench/CameraTools';
import { CharacterStrip } from '../../workbench/CharacterStrip';
import { PresetSelect, ViewPresetSelect } from '../../workbench/PresetSelect';
import { TopLine } from '../../workbench/TopLine';
import {
  applyCameraView,
  captureScreenshot,
  collapseAllPanels,
  faceCameraSubject,
  frameCameraSubject,
  resetCameraView,
  selectLookPreset,
  setCameraLocked,
  setTopBarOpen,
  showCharacter,
  toggleFirstPerson,
} from '../store';
import { useFirstPerson, useText, useWorkbench } from './hooks';
import { useMessages } from './messages';
import { SiteCorner } from './SiteCorner';

/** The top line; folding the tools leaves the characters and the page's controls. */
export function TopBar() {
  const open = useWorkbench((state) => state.layout.topBarOpen);
  const controlling = useWorkbench((state) => state.control.controlled !== undefined);
  return (
    <TopLine
      left={open && <SceneTools />}
      // Under control the squad bar is what switches characters
      characters={!controlling && <StageCharacters />}
      right={
        <>
          <StageCameraTools open={open} />
          <SiteCorner />
        </>
      }
    />
  );
}

function StageCharacters() {
  const characters = useWorkbench((state) => state.characters);
  const subjectId = useWorkbench((state) => state.subjectId);
  const tx = useText();
  return (
    <CharacterStrip
      entries={characters
        .filter((character) => character.onStage || character.loading)
        .map(({ assetId, label, name, portrait, loading }) => ({
          id: assetId,
          name: tx(name),
          title: `${tx(name)} (${label})`,
          portrait,
          loading,
        }))}
      currentId={subjectId}
      onSelect={(id) => void showCharacter(id)}
    />
  );
}

function SceneTools() {
  const looks = useWorkbench((state) => state.looks);
  const activeLookId = useWorkbench((state) => state.activeLookId);
  const m = useMessages();
  const tx = useText();
  return (
    <div className="hgrp-topbar hgrp-glass-panel">
      <PresetSelect
        icon={<Sun size={13} />}
        label={m.topBar.lookPreset}
        value={activeLookId}
        options={looks.map((look) => ({
          id: look.id,
          label: look.builtin ? tx(look.label) : m.common.savedLook(tx(look.label)),
        }))}
        onSelect={selectLookPreset}
      />
      <ViewPresetSelect onSelect={applyCameraView} />
    </div>
  );
}

function StageCameraTools({ open }: { open: boolean }) {
  const hasSubject = useWorkbench((state) => state.subjectLabel !== '');
  const locked = useWorkbench((state) => state.cameraLocked);
  const firstPerson = useFirstPerson();
  return (
    <CameraTools
      open={open}
      onOpenChange={setTopBarOpen}
      onCollapseAll={collapseAllPanels}
      locked={locked}
      onLockedChange={setCameraLocked}
      firstPerson={firstPerson}
      canFirstPerson={hasSubject}
      onFirstPerson={toggleFirstPerson}
      onFrame={frameCameraSubject}
      onFace={faceCameraSubject}
      onReset={resetCameraView}
      onScreenshot={() => void captureScreenshot()}
    />
  );
}
