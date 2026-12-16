import { DropdownMenu, IconButton, Tooltip } from '@radix-ui/themes';
import { Gamepad2, Info, Languages, LogOut, Settings, Sliders } from 'lucide-react';
import { LanguageMenuContent } from './LanguageMenu';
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

/**
 * The page's own controls in the top-right corner, apart from the tools that act on the scene:
 * control mode in and out, the inspector and the settings, then the language and the about
 * page. The inspector opens under it.
 */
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
      <Tooltip content={t.inspector}>
        <ToggleIconButton
          size="1"
          pressed={inspectorOpen}
          onClick={() => setInspectorOpen(!inspectorOpen)}
          aria-label={t.inspectorLabel}
        >
          <Sliders size={13} />
        </ToggleIconButton>
      </Tooltip>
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
      <span className="hgrp-divider-v" />
      <DropdownMenu.Root>
        <Tooltip content={m.common.language}>
          <DropdownMenu.Trigger>
            <IconButton size="1" variant="ghost" color="gray" aria-label={m.common.language}>
              <Languages size={13} />
            </IconButton>
          </DropdownMenu.Trigger>
        </Tooltip>
        <LanguageMenuContent />
      </DropdownMenu.Root>
      <Tooltip content={t.about}>
        <IconButton
          size="1"
          variant="ghost"
          color="gray"
          onClick={() => setAboutOpen(true)}
          aria-label={t.aboutLabel}
        >
          <Info size={13} />
        </IconButton>
      </Tooltip>
    </nav>
  );
}
