import { World } from '@ecs/core/ecs/World';
import '@radix-ui/themes/styles.css';
import { createRoot } from 'react-dom/client';
import { registerShortcut } from '../shortcuts';
import { installUIVisibility } from '../visibility';
import { MobileWorkbenchApp } from './components/MobileWorkbenchApp';
import { WorkbenchApp } from './components/WorkbenchApp';
import { isMobileDevice } from '@ecs/utils/platform';
import { HGRP_SQUAD_SIZE } from '../../stages/hgrp/control';
import { connectEditor } from './editor';
import {
  connectHGRPWorkbench,
  isControlling,
  isLeadingSquad,
  isTimeStopped,
  switchControl,
  toggleFreeCamera,
  toggleInspector,
  toggleShortcuts,
  toggleStateMachine,
  stepTimeScale,
  toggleTimeStop,
} from './store';
import './styles/controls.css';
import './styles/tokens.css';
import './styles/workbench.css';
import './styles/mobile.css';

// `?layout=mobile` / `?layout=desktop` pick a workbench regardless of the device (`ui` is the scene request's)
function usesMobileUI(): boolean {
  const layout = new URLSearchParams(location.search).get('layout');
  if (layout === 'mobile') return true;
  if (layout === 'desktop') return false;
  return isMobileDevice();
}

export function mountHGRPWorkbench(world: World): () => void {
  installUIVisibility();

  const host = document.createElement('div');
  host.id = 'hgrp-workbench-root';
  document.body.appendChild(host);

  const disconnect = connectHGRPWorkbench(world);
  const disconnectEditor = connectEditor();
  const root = createRoot(host);
  root.render(usesMobileUI() ? <MobileWorkbenchApp /> : <WorkbenchApp />);

  const offInspector = registerShortcut({
    code: 'KeyP',
    key: 'P',
    description: { en: 'Open or close the inspector panel', zh: '打开或关闭检查器面板' },
    handler: toggleInspector,
  });
  const offHelp = registerShortcut({
    code: 'Question',
    key: '?',
    description: { en: 'Keyboard shortcuts', zh: '键盘快捷键' },
    handler: toggleShortcuts,
  });

  const offSquad = Array.from({ length: HGRP_SQUAD_SIZE }, (_, index) =>
    registerShortcut({
      code: `Digit${index + 1}`,
      key: `${index + 1}`,
      description: {
        en: `Control squad member ${index + 1} (control mode)`,
        zh: `操控编队第 ${index + 1} 位角色（操控模式）`,
      },
      handler: () => switchControl(index),
      // A freed camera is the orbit camera, whose views take the digits
      when: isLeadingSquad,
    }),
  );

  const offTimeStop = registerShortcut({
    code: 'KeyZ',
    key: 'Z',
    description: {
      en: 'Stop or resume time; the camera stays free (control mode)',
      zh: '时停或恢复；相机仍可自由移动（操控模式）',
    },
    handler: toggleTimeStop,
    when: isControlling,
  });

  const offFreeCamera = registerShortcut({
    code: 'KeyX',
    key: 'X',
    description: {
      en: 'Free the camera from the character, or give it back (time stopped)',
      zh: '让相机脱离角色，或回到角色（时停中）',
    },
    handler: toggleFreeCamera,
    when: isTimeStopped,
  });

  const offStateMachine = registerShortcut({
    code: 'KeyM',
    key: 'M',
    description: {
      en: 'Fold or unfold the state machine panel (control mode)',
      zh: '折叠或展开状态机面板（操控模式）',
    },
    handler: toggleStateMachine,
    when: isControlling,
  });

  // The controlled character's skill keys, which Input3DSystem reads: listed for the hint, and
  // held so no stage key takes them while a character is controlled
  const offSkills = (
    [
      ['KeyE', 'E', { en: 'Skill (controlled character)', zh: '战技（操控角色）' }],
      ['KeyQ', 'Q', { en: 'Ultimate skill (controlled character)', zh: '终结技（操控角色）' }],
      ['KeyR', 'R', { en: 'Combo skill (controlled character)', zh: '连携技（操控角色）' }],
    ] as const
  ).map(([code, key, description]) =>
    registerShortcut({ code, key, description: { ...description }, when: isControlling }),
  );

  const offSlower = registerShortcut({
    code: 'BracketLeft',
    key: '[',
    description: {
      en: 'Slow time down a step (control mode)',
      zh: '时间流速降一档（操控模式）',
    },
    handler: () => stepTimeScale(-1),
    when: isControlling,
  });

  const offFaster = registerShortcut({
    code: 'BracketRight',
    key: ']',
    description: {
      en: 'Speed time up a step (control mode)',
      zh: '时间流速升一档（操控模式）',
    },
    handler: () => stepTimeScale(1),
    when: isControlling,
  });

  return () => {
    offInspector();
    offTimeStop();
    offStateMachine();
    offSlower();
    offFaster();
    offFreeCamera();
    offHelp();
    for (const off of offSquad) off();
    for (const off of offSkills) off();
    root.unmount();
    disconnectEditor();
    disconnect();
    host.remove();
  };
}
