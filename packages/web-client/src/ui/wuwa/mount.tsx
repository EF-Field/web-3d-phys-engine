import '@radix-ui/themes/styles.css';
import { createRoot } from 'react-dom/client';
import {
  canToggleWuwaFirstPerson,
  toggleWuwaFirstPerson,
  type WuwaControls,
} from '../../stages/wuwa';
import '../hgrp/styles/controls.css';
import '../hgrp/styles/tokens.css';
import '../hgrp/styles/workbench.css';
import '../hgrp/styles/mobile.css';
import { registerShortcut } from '../shortcuts';
import { connectPreferences } from '../hgrp/preferences';
import { installUIVisibility } from '../visibility';
import { connectWorkbenchWorld, getActiveCameraComponents } from '../workbench/world';
import { usesMobileUI } from '../workbench/mobile/MobileShell';
import { WuwaMobileApp } from './MobileApp';
import { WuwaApp, wuwaLayout } from './WuwaApp';

/** The wuwa stage's workbench: the HGRP workbench's layout, roster left, inspector right. */
export function mountWuwaWorkbench(controls: WuwaControls): () => void {
  installUIVisibility();
  const disconnect = connectWorkbenchWorld(controls.world);
  connectPreferences(getActiveCameraComponents);
  const host = document.createElement('div');
  host.id = 'wuwa-workbench-root';
  document.body.appendChild(host);
  const root = createRoot(host);
  root.render(
    usesMobileUI() ? <WuwaMobileApp controls={controls} /> : <WuwaApp controls={controls} />,
  );
  const offInspector = registerShortcut({
    code: 'KeyP',
    key: 'P',
    group: 'general',
    description: { en: 'Open or close the inspector panel', zh: '打开或关闭检查器面板' },
    handler: () => wuwaLayout.setState((s) => ({ inspectorOpen: !s.inspectorOpen })),
  });
  const offHelp = registerShortcut({
    code: 'Question',
    key: '?',
    group: 'general',
    description: { en: 'Keyboard shortcuts', zh: '键盘快捷键' },
    handler: () => wuwaLayout.setState((s) => ({ shortcutsOpen: !s.shortcutsOpen })),
  });
  const offFirstPerson = registerShortcut({
    code: 'KeyV',
    key: 'V',
    group: 'character',
    description: {
      en: 'See from the character’s eyes, or leave them',
      zh: '进入 / 退出第一人称',
    },
    handler: toggleWuwaFirstPerson,
    when: canToggleWuwaFirstPerson,
  });
  return () => {
    offFirstPerson();
    offInspector();
    offHelp();
    root.unmount();
    host.remove();
    disconnect();
  };
}
