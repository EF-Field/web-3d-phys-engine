import { Inspector } from '../../workbench/Inspector';
import { setInspectorOpen, setInspectorTab } from '../store';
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

export function InspectorDrawer() {
  const open = useWorkbench((state) => state.layout.inspectorOpen);
  const activeTab = useWorkbench((state) => state.layout.inspectorTab);
  const t = useMessages().inspector.tabs;
  if (!open) return null;
  return (
    <Inspector
      tabs={[
        { id: 'stage', label: t.stage, render: () => <StageTab /> },
        { id: 'scene', label: t.scene, render: () => <SceneTab /> },
        { id: 'character', label: t.character, render: () => <CharacterTab /> },
        { id: 'camera', label: t.camera, render: () => <CameraTab /> },
        { id: 'physics', label: t.physics, render: () => <PhysicsTab /> },
        { id: 'mmd', label: t.mmd, render: () => <MmdTab /> },
        { id: 'export', label: t.export, render: () => <ExportTab /> },
        { id: 'debug', label: t.debug, render: () => <DebugTab /> },
      ]}
      active={activeTab}
      onActiveChange={setInspectorTab}
      onClose={() => setInspectorOpen(false)}
    />
  );
}
