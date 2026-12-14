import { IconButton, Tooltip } from '@radix-ui/themes';
import { Gamepad2, LogOut, Settings } from 'lucide-react';
import { useMessages } from './messages';
import {
  enterControl,
  exitControl,
  setInspectorOpen,
  setInspectorTab,
  setSettingsOpen,
} from '../store';
import { useText, useWorkbench } from './hooks';
import { ToggleIconButton } from './ToggleIconButton';

/**
 * The page's own controls in the top-right corner, apart from the tools that act on the scene:
 * control mode in and out, and the settings. The inspector sits under it.
 */
export function SiteCorner() {
  const m = useMessages();
  const t = m.corner;
  const tx = useText();
  const control = useWorkbench((state) => state.control);
  const subjectName = useWorkbench((state) => state.subjectName);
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
    <nav className="hgrp-site-corner hgrp-corner-pill hgrp-glass-panel" aria-label={t.ariaLabel}>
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
      <span className="hgrp-divider-v" />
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
    </nav>
  );
}
