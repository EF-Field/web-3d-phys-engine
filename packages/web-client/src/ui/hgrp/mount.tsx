import { World } from '@ecs/core/ecs/World';
import '@radix-ui/themes/styles.css';
import { createRoot } from 'react-dom/client';
import { registerShortcut } from '../shortcuts';
import { installUIVisibility } from '../visibility';
import { MobileWorkbenchApp } from './components/MobileWorkbenchApp';
import { WorkbenchApp } from './components/WorkbenchApp';
import { usesMobileUI } from '../workbench/mobile/MobileShell';
import { HGRP_SQUAD_SIZE } from '../../stages/hgrp/control';
import { connectCutscene } from './cutscene';
import { connectEditor } from './editor';
import {
  connectHGRPWorkbench,
  isControlling,
  canToggleFirstPerson,
  isLeadingSquad,
  isTimeStopped,
  switchControl,
  toggleClipPicker,
  toggleFirstPerson,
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

export function mountHGRPWorkbench(world: World): () => void {
  installUIVisibility();

  const host = document.createElement('div');
  host.id = 'hgrp-workbench-root';
  document.body.appendChild(host);

  const disconnect = connectHGRPWorkbench(world);
  const disconnectEditor = connectEditor();
  const disconnectCutscene = connectCutscene();
  const root = createRoot(host);
  root.render(usesMobileUI() ? <MobileWorkbenchApp /> : <WorkbenchApp />);

  const offInspector = registerShortcut({
    code: 'KeyP',
    key: 'P',
    group: 'general',
    description: { en: 'Open or close the inspector panel', zh: '打开或关闭检查器面板' },
    handler: toggleInspector,
  });
  const offHelp = registerShortcut({
    code: 'Question',
    key: '?',
    group: 'general',
    description: { en: 'Keyboard shortcuts', zh: '键盘快捷键' },
    handler: toggleShortcuts,
  });

  const offSquad = Array.from({ length: HGRP_SQUAD_SIZE }, (_, index) =>
    registerShortcut({
      code: `Digit${index + 1}`,
      key: `${index + 1}`,
      group: 'character',
      description: {
        en: 'Control the squad member in that place',
        zh: '切换到编队中对应位置的角色',
      },
      handler: () => switchControl(index),
      // A freed camera is the orbit camera, whose views take the digits
      when: isLeadingSquad,
    }),
  );

  const offTimeStop = registerShortcut({
    code: 'KeyZ',
    key: 'Z',
    group: 'time',
    description: {
      en: 'Stop or resume time; the camera stays free',
      zh: '时停或恢复；相机仍可自由移动',
    },
    handler: toggleTimeStop,
    when: isControlling,
  });

  const offFreeCamera = registerShortcut({
    code: 'KeyX',
    key: 'X',
    group: 'time',
    description: {
      en: 'Free the camera from the character, or give it back (time stopped)',
      zh: '让相机脱离角色，或回到角色（时停中）',
    },
    handler: toggleFreeCamera,
    when: isTimeStopped,
  });

  const offFirstPerson = registerShortcut({
    code: 'KeyV',
    key: 'V',
    group: 'character',
    description: {
      en: 'See from the character’s eyes, or leave them',
      zh: '进入 / 退出第一人称',
    },
    handler: toggleFirstPerson,
    when: canToggleFirstPerson,
  });

  const offClipPicker = registerShortcut({
    code: 'KeyN',
    key: 'N',
    group: 'character',
    description: {
      en: 'Pick a clip for the character to play; moving or acting ends it',
      zh: '选一个动作播放；移动或出招会打断',
    },
    handler: toggleClipPicker,
    when: isControlling,
  });

  const offStateMachine = registerShortcut({
    code: 'KeyM',
    key: 'M',
    group: 'character',
    description: {
      en: 'Fold or unfold the state machine panel',
      zh: '折叠或展开状态机面板',
    },
    handler: toggleStateMachine,
    when: isControlling,
  });

  // The controlled character's skill keys, which Input3DSystem reads: listed for the hint, and
  // held so no stage key takes them while a character is controlled
  const offSkills = (
    [
      ['KeyE', 'E', { en: 'Skill', zh: '战技' }],
      ['KeyQ', 'Q', { en: 'Ultimate skill', zh: '终结技' }],
      ['KeyR', 'R', { en: 'Combo skill', zh: '连携技' }],
    ] as const
  ).map(([code, key, description]) =>
    registerShortcut({
      code,
      key,
      group: 'character',
      description: { ...description },
      when: isControlling,
    }),
  );

  const timeStep = { en: 'Slow time down / speed it up a step', zh: '时间流速降 / 升一档' };
  const offSlower = registerShortcut({
    code: 'BracketLeft',
    key: '[',
    group: 'time',
    description: timeStep,
    handler: () => stepTimeScale(-1),
    when: isControlling,
  });

  const offFaster = registerShortcut({
    code: 'BracketRight',
    key: ']',
    group: 'time',
    description: timeStep,
    handler: () => stepTimeScale(1),
    when: isControlling,
  });

  return () => {
    offInspector();
    offTimeStop();
    offFirstPerson();
    offClipPicker();
    offStateMachine();
    offSlower();
    offFaster();
    offFreeCamera();
    offHelp();
    for (const off of offSquad) off();
    for (const off of offSkills) off();
    root.unmount();
    disconnectCutscene();
    disconnectEditor();
    disconnect();
    host.remove();
  };
}
