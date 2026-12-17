import { ActiveCameraTag } from '@ecs/components/rendering/camera/ActiveCameraTag';
import { CameraControlComponent } from '@ecs/components/rendering/camera/CameraControlComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import { CLICK_SLOP } from '@ecs/systems/interaction/Input3DSystem';
import type { World } from '@ecs/core/ecs/World';
import { isSceneSurfaceEvent, isTypingTarget } from '@ecs/utils/sceneSurface';
import type { Cell } from '@factory/index';
import { orbitPickPlane, orbitProject } from '../../ui/camera/pick';
import { registerShortcut } from '../../ui/shortcuts';
import { FactoryCameraViews } from './camera';
import { installPortLabels } from './portLabels';
import { type FactorySession, HOTBAR_SLOTS } from './session';

/**
 * The factory's pointer and keys: the left button uses the tool in hand on the grid cell under
 * the pointer and the right one cancels it; while editing in the build view with the selection
 * tool, a left drag frames what to select, or starting on the selection, moves it. The keys
 * pick tools and turn what is being placed, copy and paste the selection; Tab switches between
 * viewing and editing and Caps Lock between the normal and the build view (`camera.ts`).
 * Returns the uninstall.
 */
export function installFactoryInput(world: World, session: FactorySession): () => void {
  const camera = world.getEntitiesWithComponents([ActiveCameraTag])[0] as Entity | undefined;
  const control = camera?.getComponent<CameraControlComponent>(
    CameraControlComponent.componentName,
  );
  if (!camera || !control) return () => {};

  const uninstallPortLabels = installPortLabels(camera, session);
  const views = new FactoryCameraViews(control);
  session.camera = views;
  views.show(session.store.getState().view);
  const unsubscribe = session.store.subscribe((state, previous) => {
    if (state.view !== previous.view) views.show(state.view);
  });

  // Caps Lock reports a press as keydown on some platforms and as keydown or keyup (as the
  // lock turns on or off) on others: a view switch is a change of the lock's state, whichever
  // event carries it
  let capsLock: boolean | undefined;
  const onCapsLock = (event: KeyboardEvent) => {
    if (event.code !== 'CapsLock') return;
    const locked = event.getModifierState('CapsLock');
    if (locked === capsLock) return;
    capsLock = locked;
    if (isTypingTarget(event.target)) return;
    session.setView(session.store.getState().view === 'build' ? 'normal' : 'build');
  };
  window.addEventListener('keydown', onCapsLock);
  window.addEventListener('keyup', onCapsLock);

  const cellAt = (event: PointerEvent): Cell | undefined => {
    const ground = isSceneSurfaceEvent(event) ? orbitPickPlane(camera, event) : undefined;
    return ground && { x: Math.round(ground[0]), z: Math.round(ground[1]) };
  };
  // A drag moves the camera, or with the selection tool while editing in the build view, the
  // left one frames a selection; a left click uses the tool and a right click cancels what is in hand, as Esc does
  const frame = document.createElement('div');
  frame.className = 'factory-select-frame';
  document.body.append(frame);
  let pressed:
    | {
        button: number;
        x: number;
        y: number;
        framing?: { surface: DOMRect };
        /** The drag moves the selection it started on */
        moving?: boolean;
      }
    | undefined;
  const framed = (event: PointerEvent) => {
    if (!pressed?.framing) return undefined;
    const moved = Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y);
    if (moved <= CLICK_SLOP) return undefined;
    return {
      left: Math.min(pressed.x, event.clientX),
      top: Math.min(pressed.y, event.clientY),
      right: Math.max(pressed.x, event.clientX),
      bottom: Math.max(pressed.y, event.clientY),
    };
  };
  const onMove = (event: PointerEvent) => {
    session.pointerMove(cellAt(event));
    const box = framed(event);
    frame.style.display = box ? 'block' : 'none';
    if (box) {
      Object.assign(frame.style, {
        left: `${box.left}px`,
        top: `${box.top}px`,
        width: `${box.right - box.left}px`,
        height: `${box.bottom - box.top}px`,
      });
    }
  };
  const onDown = (event: PointerEvent) => {
    if ((event.button !== 0 && event.button !== 2) || !isSceneSurfaceEvent(event)) {
      pressed = undefined;
      return;
    }
    const { editing, tool, view } = session.store.getState();
    pressed = { button: event.button, x: event.clientX, y: event.clientY };
    // In the build view, the selection tool's left drag moves the selection when it starts on
    // it, and frames a new one anywhere else
    if (event.button !== 0 || !editing || view !== 'build' || tool.kind !== 'select') return;
    const cell = cellAt(event);
    if (cell && session.startMove(cell)) pressed.moving = true;
    else pressed.framing = { surface: (event.target as HTMLElement).getBoundingClientRect() };
  };
  const onUp = (event: PointerEvent) => {
    if (!pressed || event.button !== pressed.button) return;
    const box = framed(event);
    const { surface } = pressed.framing ?? {};
    const moved = Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y);
    const moving = pressed.moving;
    pressed = undefined;
    frame.style.display = 'none';
    if (moving) {
      session.endMove(moved > CLICK_SLOP ? cellAt(event) : undefined);
      if (moved > CLICK_SLOP) return;
    }
    if (box && surface) {
      session.selectArea((x, z) => {
        const at = orbitProject(camera, [x, 0, z], surface);
        return (
          !!at && at.x >= box.left && at.x <= box.right && at.y >= box.top && at.y <= box.bottom
        );
      });
      return;
    }
    if (moved > CLICK_SLOP) return;
    if (event.button === 2) {
      session.cancel();
      return;
    }
    const cell = cellAt(event);
    if (cell) session.click(cell);
  };
  document.addEventListener('pointermove', onMove);
  document.addEventListener('pointerdown', onDown);
  document.addEventListener('pointerup', onUp);

  // Copy and paste come with Ctrl (Cmd on a Mac), which the shortcut table leaves to the browser
  const onClipboardKey = (event: KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || isTypingTarget(event.target)) return;
    if (event.code === 'KeyC') session.copy();
    else if (event.code === 'KeyV') session.paste();
    else return;
    event.preventDefault();
  };
  window.addEventListener('keydown', onClipboardKey);

  const keys = [
    registerShortcut({
      code: 'Tab',
      key: 'Tab',
      group: 'factory',
      description: {
        en: 'Switch between viewing and editing the factory',
        zh: '切换查看 / 编辑工厂',
      },
      handler: () => session.setEditing(!session.store.getState().editing),
    }),
    registerShortcut({
      code: 'CapsLock',
      key: 'Caps Lock',
      group: 'factory',
      description: {
        en: 'Switch between the normal and the build view',
        zh: '切换普通视角 / 建造视角',
      },
    }),
    registerShortcut({
      code: 'Home',
      key: 'Home',
      group: 'factory',
      description: { en: 'Reset the camera', zh: '重置相机' },
      handler: () => session.resetCamera(),
    }),
    registerShortcut({
      code: 'KeyR',
      key: 'R',
      group: 'factory',
      description: {
        en: 'Turn what is being placed, or the selection where it stands',
        zh: '旋转要放置的建筑或传送带，或原地旋转所选',
      },
      handler: () => session.rotate(),
    }),
    registerShortcut({
      code: 'KeyM',
      key: 'M',
      group: 'factory',
      description: { en: 'Building menu', zh: '建筑菜单' },
      handler: () => (session.store.getState().menu ? session.closeMenu() : session.openMenu()),
    }),
    ...Array.from({ length: HOTBAR_SLOTS }, (_, slot) =>
      registerShortcut({
        code: `Digit${slot + 1}`,
        key: `${slot + 1}`,
        group: 'factory',
        description: {
          en: `Hotbar slot ${slot + 1}: its building, or pick one`,
          zh: `快捷栏 ${slot + 1}：拿起该建筑，空位则打开菜单选择`,
        },
        handler: () => session.useSlot(slot),
      }),
    ),
    registerShortcut({
      code: 'KeyE',
      key: 'E',
      group: 'factory',
      description: {
        en: 'Belt tool: click where the belt starts, then where it ends',
        zh: '传送带工具：点击起点，再点击终点',
      },
      handler: () => session.setTool({ kind: 'belt' }),
    }),
    registerShortcut({
      code: 'KeyQ',
      key: 'Q',
      group: 'factory',
      description: {
        en: 'Pipe tool: click where the pipe starts, then where it ends',
        zh: '管道工具：点击起点，再点击终点',
      },
      handler: () => session.setTool({ kind: 'pipe' }),
    }),
    registerShortcut({
      code: 'KeyX',
      key: 'X',
      group: 'factory',
      description: {
        en: 'Remove the selection; with nothing selected, the remove tool on and off',
        zh: '删除所选；未选中时进入 / 退出拆除模式',
      },
      handler: () => session.removeSelectedOrErase(),
    }),
    registerShortcut({
      code: 'Copy',
      key: 'Ctrl / ⌘ C',
      group: 'factory',
      description: { en: 'Copy the selection', zh: '复制所选' },
    }),
    registerShortcut({
      code: 'Paste',
      key: 'Ctrl / ⌘ V',
      group: 'factory',
      description: {
        en: 'Paste: R turns it, a click places it',
        zh: '粘贴：R 旋转，点击放置',
      },
    }),
    registerShortcut({
      code: 'Escape',
      key: 'Esc',
      group: 'factory',
      description: {
        en: 'Cancel, as a right click does: the belt being laid, then back to selecting, then the selection',
        zh: '取消（同右键点击）：先取消正在铺的传送带，再回到选择，再清空所选',
      },
      handler: () => session.cancel(),
    }),
  ];

  return () => {
    session.camera = undefined;
    unsubscribe();
    window.removeEventListener('keydown', onCapsLock);
    window.removeEventListener('keyup', onCapsLock);
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerdown', onDown);
    document.removeEventListener('pointerup', onUp);
    window.removeEventListener('keydown', onClipboardKey);
    frame.remove();
    uninstallPortLabels();
    for (const off of keys) off();
  };
}
