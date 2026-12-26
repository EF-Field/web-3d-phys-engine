import type { ReactNode } from 'react';
import { Inspector } from '../../workbench/Inspector';
import { INSPECTOR_TABS, type InspectorTabId, setInspectorOpen, setInspectorTab } from '../store';
import { CameraTab } from './CameraTab';
import { CharacterTab } from './CharacterTab';
import { DebugTab } from './DebugTab';
import { ExportTab } from './ExportTab';
import { MmdTab } from './MmdTab';
import { PhysicsTab } from './PhysicsTab';
import { SceneTab } from './SceneTab';
import { StageTab } from './StageTab';
import { useMessages } from './messages';
import { useWorkbench } from './hooks';

const TAB_CONTENT: Record<InspectorTabId, () => ReactNode> = {
  stage: () => <StageTab />,
  scene: () => <SceneTab />,
  character: () => <CharacterTab />,
  camera: () => <CameraTab />,
  physics: () => <PhysicsTab />,
  mmd: () => <MmdTab />,
  export: () => <ExportTab />,
  debug: () => <DebugTab />,
};

export function InspectorDrawer() {
  const open = useWorkbench((state) => state.layout.inspectorOpen);
  const activeTab = useWorkbench((state) => state.layout.inspectorTab);
  const t = useMessages().inspector.tabs;
  if (!open) return null;
  return (
    <Inspector
      tabs={INSPECTOR_TABS.map((id) => ({ id, label: t[id], render: TAB_CONTENT[id] }))}
      active={activeTab}
      onActiveChange={setInspectorTab}
      onClose={() => setInspectorOpen(false)}
    />
  );
}
