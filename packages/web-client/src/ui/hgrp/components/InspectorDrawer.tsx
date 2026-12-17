import { IconButton, Tabs } from '@radix-ui/themes';
import { Sliders, X } from 'lucide-react';
import { InspectorTabId, setInspectorOpen, setInspectorTab } from '../store';
import { CameraTab } from './CameraTab';
import { CharacterTab } from './CharacterTab';
import { DebugTab } from './DebugTab';
import { MmdTab } from './MmdTab';
import { PhysicsTab } from './PhysicsTab';
import { SceneTab } from './SceneTab';
import { StageTab } from './StageTab';
import { useMessages } from './messages';
import { useWorkbench } from './hooks';

export function InspectorDrawer() {
  const open = useWorkbench((state) => state.layout.inspectorOpen);
  const activeTab = useWorkbench((state) => state.layout.inspectorTab);
  const t = useMessages().inspector;
  if (!open) return null;

  return (
    <aside className="hgrp-inspector hgrp-glass-panel" aria-label={t.ariaLabel}>
      <div className="hgrp-panel-header">
        <span className="hgrp-panel-title">
          <Sliders size={14} />
          <span>{t.title}</span>
        </span>
        <IconButton
          size="1"
          variant="ghost"
          color="gray"
          onClick={() => setInspectorOpen(false)}
          aria-label={t.close}
        >
          <X size={14} />
        </IconButton>
      </div>

      <Tabs.Root
        className="hgrp-inspector-tabs"
        value={activeTab}
        onValueChange={(value) => setInspectorTab(value as InspectorTabId)}
      >
        <Tabs.List size="1" className="hgrp-inspector-tablist">
          <Tabs.Trigger value="stage">{t.tabs.stage}</Tabs.Trigger>
          <Tabs.Trigger value="scene">{t.tabs.scene}</Tabs.Trigger>
          <Tabs.Trigger value="character">{t.tabs.character}</Tabs.Trigger>
          <Tabs.Trigger value="camera">{t.tabs.camera}</Tabs.Trigger>
          <Tabs.Trigger value="physics">{t.tabs.physics}</Tabs.Trigger>
          <Tabs.Trigger value="mmd">{t.tabs.mmd}</Tabs.Trigger>
          <Tabs.Trigger value="debug">{t.tabs.debug}</Tabs.Trigger>
        </Tabs.List>

        <div className="hgrp-inspector-scroll">
          {activeTab === 'stage' && <StageTab />}
          {activeTab === 'character' && <CharacterTab />}
          {activeTab === 'camera' && <CameraTab />}
          {activeTab === 'scene' && <SceneTab />}
          {activeTab === 'physics' && <PhysicsTab />}
          {activeTab === 'mmd' && <MmdTab />}
          {activeTab === 'debug' && <DebugTab />}
        </div>
      </Tabs.Root>
    </aside>
  );
}
