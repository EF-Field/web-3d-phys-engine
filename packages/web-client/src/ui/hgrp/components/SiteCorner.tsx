import { IconButton, Tooltip } from '@radix-ui/themes';
import { Gamepad2, LogOut, Settings } from 'lucide-react';
import { SiteCorner as Corner } from '../../workbench/SiteCorner';
import { useMessages } from './messages';
import {
  enterControl,
  exitControl,
  setAboutOpen,
  setInspectorOpen,
  setInspectorTab,
  setSettingsOpen,
} from '../store';
import { useText, useWorkbench } from './hooks';
import { ToggleIconButton } from './ToggleIconButton';

/** The corner controls with control mode in and out ahead of them, and the settings. */
export function SiteCorner() {
  const m = useMessages();
  const t = m.corner;
  const tx = useText();
  const control = useWorkbench((state) => state.control);
  const subjectName = useWorkbench((state) => state.subjectName);
  const inspectorOpen = useWorkbench((state) => state.layout.inspectorOpen);
  const controlLabel = control.controlled
    ? m.camera.exitControl
    : m.camera.controlSubject(subjectName ? tx(subjectName) : '');
  const toggleControl = () => {
    if (control.controlled) exitControl();
    else if (control.bodyTypes.length === 0) void enterControl();
    else {
      // A subject without battle data needs its locomotion set chosen, which the camera tab asks
      setInspectorTab('camera');
      setInspectorOpen(true);
    }
  };
  return (
    <Corner
      leading={
        <Tooltip content={controlLabel}>
          <ToggleIconButton
            size="1"
            pressed={control.controlled !== undefined}
            disabled={!control.controlled && !control.available}
            onClick={toggleControl}
            aria-label={controlLabel}
          >
            {control.controlled ? <LogOut size={13} /> : <Gamepad2 size={13} />}
          </ToggleIconButton>
        </Tooltip>
      }
      settings={
        <Tooltip content={t.settings}>
          <IconButton
            size="1"
            variant="ghost"
            color="gray"
            onClick={() => setSettingsOpen(true)}
            aria-label={t.settingsLabel}
          >
            <Settings size={13} />
          </IconButton>
        </Tooltip>
      }
      inspectorOpen={inspectorOpen}
      onInspectorOpenChange={setInspectorOpen}
      onAbout={() => setAboutOpen(true)}
    />
  );
}
