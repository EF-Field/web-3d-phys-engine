import { Input3DComponent, type Input3DPress } from '../../components/interaction/Input3DComponent';
import { ActiveCameraTag } from '../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../components/rendering/camera/Camera3DComponent';
import { CameraControlComponent } from '../../components/rendering/camera/CameraControlComponent';
import { PlayerControlComponent } from '../../components/movement/PlayerControlComponent';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { Entity } from '@ecs/core/ecs/Entity';
import { System } from '@ecs/core/ecs/System';
import { isSceneSurfaceEvent, isTypingTarget } from '../../utils/sceneSurface';
import type { InputAction } from '../../core/replay/input';

const KEY_MAP_3D = {
  KeyW: 'forward',
  KeyS: 'backward',
  KeyA: 'left',
  KeyD: 'right',
  Space: 'up',
  KeyC: 'down',
  ShiftLeft: 'sprint',
  ShiftRight: 'sprint',
  ControlLeft: 'walk',
  ControlRight: 'walk',
  // Held, it frees the cursor a camera keeps locked
  AltLeft: 'cursor',
  AltRight: 'cursor',
  KeyE: 'skill',
  KeyQ: 'ultimate',
  KeyR: 'comboSkill',
} as const;

// Keys that mean something only to a character under the player's control. Without one they
// stay the browser's: an R in a viewer is nobody's key
const CHARACTER_ACTIONS: ReadonlySet<string> = new Set(['walk', 'skill', 'ultimate', 'comboSkill']);

// A left press released within this many pixels of where it went down is a click; further, it
// was a drag of the camera
export const CLICK_SLOP = 4;

type KeyMap3D = typeof KEY_MAP_3D;
type Action3D = KeyMap3D[keyof KeyMap3D];

export class Input3DSystem extends System {
  private keyState: Record<Action3D, boolean> = {
    forward: false,
    backward: false,
    left: false,
    right: false,
    up: false,
    down: false,
    sprint: false,
    walk: false,
    skill: false,
    ultimate: false,
    comboSkill: false,
    cursor: false,
  };

  private inputEntities: Set<Entity> = new Set();
  private rootElement: HTMLElement;

  // mouse state
  private mouseButtons: Set<number> = new Set();
  // Where the left button went down on the scene; undefined while it is up
  private pressedAt: [number, number] | undefined;
  // Where the primary touch is, for the pinch a second finger starts
  private primaryAt: [number, number] = [0, 0];
  // The touch or pen pointer that holds the left button; undefined while none does
  private touchPointer: number | undefined;
  // The two fingers of a pinch and their spacing at the last move; undefined while none
  private pinch: { ids: [number, number]; points: [number, number][]; spacing: number } | undefined;
  private isPointerLocked: boolean = false;
  // Whether the active camera asked for the lock as of the last update
  private lockWanted = false;

  constructor(rootElement: HTMLElement) {
    super('Input3DSystem', SystemPriorities.INPUT, 'logic', { clock: 'presentation' });
    this.rootElement = rootElement;
  }

  init(): void {
    // keyboard events
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);

    // mouse events
    this.rootElement.addEventListener('mousemove', this.handleMouseMove);
    this.rootElement.addEventListener('mousedown', this.handleMouseDown);
    this.rootElement.addEventListener('mouseup', this.handleMouseUp);
    this.rootElement.addEventListener('contextmenu', this.handleContextMenu);
    document.addEventListener('wheel', this.handleWheel, { passive: false });

    // touch and pen events
    this.rootElement.addEventListener('pointerdown', this.handlePointerDown);
    this.rootElement.addEventListener('pointermove', this.handlePointerMove);
    this.rootElement.addEventListener('pointerup', this.handlePointerUp);
    this.rootElement.addEventListener('pointercancel', this.handlePointerUp);

    // pointer lock events
    document.addEventListener('pointerlockchange', this.handlePointerLockChange);
    document.addEventListener('pointerlockerror', this.handlePointerLockError);

    // A played run delivers its logged actions here
    this.world.replay.setInputTarget(this.apply);

    // initialize input entities
    this.updateInputEntities();

    // subscribe to entity change events
    this.world.onEntityAdded.subscribe(this.handleEntityAdded);
    this.world.onEntityRemoved.subscribe(this.handleEntityRemoved);
  }

  destroy(): void {
    // remove event listeners
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);

    this.rootElement.removeEventListener('mousemove', this.handleMouseMove);
    this.rootElement.removeEventListener('mousedown', this.handleMouseDown);
    this.rootElement.removeEventListener('mouseup', this.handleMouseUp);
    this.rootElement.removeEventListener('contextmenu', this.handleContextMenu);
    document.removeEventListener('wheel', this.handleWheel);

    this.rootElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.rootElement.removeEventListener('pointermove', this.handlePointerMove);
    this.rootElement.removeEventListener('pointerup', this.handlePointerUp);
    this.rootElement.removeEventListener('pointercancel', this.handlePointerUp);

    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);
    document.removeEventListener('pointerlockerror', this.handlePointerLockError);

    this.world.replay.setInputTarget(undefined);

    // unsubscribe
    this.world.onEntityAdded.unsubscribe(this.handleEntityAdded);
    this.world.onEntityRemoved.unsubscribe(this.handleEntityRemoved);

    this.inputEntities.clear();
  }

  private handleEntityAdded = (entity: Entity) => {
    if (entity.hasComponent(Input3DComponent.componentName)) {
      this.inputEntities.add(entity);
    }
  };

  private handleEntityRemoved = (entity: Entity) => {
    this.inputEntities.delete(entity);
  };

  private updateInputEntities(): void {
    this.inputEntities.clear();
    const entities = this.world.getEntitiesByCondition((entity) =>
      entity.hasComponent(Input3DComponent.componentName),
    );
    for (const entity of entities) {
      this.inputEntities.add(entity);
    }
  }

  // The devices' events become InputActions (core/replay/input.ts), applied by `apply`: what a
  // recorded run logs and a played one delivers in their place. What the devices themselves
  // need (taking and giving up the pointer lock, the browser's default actions) stays here, and
  // happens only while the devices are listened to.
  private handleKeyDown = (event: KeyboardEvent) => {
    if (!this.world.replay.takesDeviceInput) return;
    if (isTypingTarget(event.target)) return;
    const action = this.claim(event);
    if (action) {
      this.dispatch({ kind: 'key', action, down: true, repeat: event.repeat });
      event.preventDefault();
      if (action === 'cursor' && this.isPointerLocked) document.exitPointerLock();
    }

    // ESC exit pointer lock
    if (event.code === 'Escape' && this.isPointerLocked) {
      document.exitPointerLock();
    }
  };

  // The action a key press is for, or undefined when the press is not this system's. A chord
  // with Cmd / Ctrl belongs to the browser or the OS (Cmd+R, Cmd+W, Ctrl+C), never to the scene;
  // on macOS the key's keyup does not even arrive while Cmd is down, so a claimed key would
  // stay held. Ctrl alone is still the walk key.
  private claim(event: KeyboardEvent): Action3D | undefined {
    const action = KEY_MAP_3D[event.code as keyof KeyMap3D];
    if (!action) return undefined;
    if ((event.metaKey || event.ctrlKey) && action !== 'walk') return undefined;
    if (CHARACTER_ACTIONS.has(action) && !this.controlsCharacter()) return undefined;
    return action;
  }

  private controlsCharacter(): boolean {
    return this.world.getEntitiesWithComponents([PlayerControlComponent]).length > 0;
  }

  private handleKeyUp = (event: KeyboardEvent) => {
    if (!this.world.replay.takesDeviceInput) return;
    const action = KEY_MAP_3D[event.code as keyof KeyMap3D];
    // Released even when typing, so a key held before a field took focus does not stick
    if (action) {
      this.dispatch({ kind: 'key', action, down: false, repeat: false });
      if (!isTypingTarget(event.target)) event.preventDefault();
      // The browser grants the lock only within a short while of a gesture (the key's own
      // press): a cursor held longer than that is locked again by the next press on the scene
      if (action === 'cursor' && this.wantsLock()) this.requestLock();
    }
  };

  private handleMouseMove = (event: MouseEvent) => {
    if (!this.world.replay.takesDeviceInput) return;
    // Handle mouse movement for different camera modes
    if (this.isPointerLocked) {
      // FPS/Free mode: use locked pointer movement
      this.dispatch({ kind: 'look', dx: event.movementX, dy: event.movementY });
    } else {
      // Orbit mode: use regular mouse movement
      this.dispatch({ kind: 'move', x: event.clientX, y: event.clientY });
    }
  };

  private handleMouseDown = (event: MouseEvent) => {
    if (!this.world.replay.takesDeviceInput) return;
    // A camera gesture only starts on the scene surface; presses on UI overlays never
    // register a button, so orbit rotate/pan (gated on mouseButtons) stays inert.
    // mouseup/mousemove stay unfiltered: a drag that started on the surface must keep
    // tracking and be releasable anywhere.
    if (!isSceneSurfaceEvent(event)) return;
    // A middle press would start the browser's autoscroll instead of a drag
    if (event.button === 1) event.preventDefault();
    // The press that takes the cursor does nothing else: not a click, not a drag
    if (!this.isPointerLocked && this.wantsLock()) {
      this.requestLock();
      return;
    }
    this.dispatch({
      kind: 'button',
      button: event.button,
      down: true,
      x: event.clientX,
      y: event.clientY,
    });
  };

  // The scene's right button is a camera drag: a context menu (shown on press on macOS) would
  // swallow it
  private handleContextMenu = (event: MouseEvent) => {
    if (isSceneSurfaceEvent(event)) event.preventDefault();
  };

  // The wheel over the scene zooms the camera (which takes it from the input component); over
  // UI overlays it belongs to the panel, which keeps its scrolling
  private handleWheel = (event: WheelEvent) => {
    if (!this.world.replay.takesDeviceInput) return;
    if (!isSceneSurfaceEvent(event)) return;
    event.preventDefault();
    const surface = event.target instanceof HTMLElement ? event.target : this.rootElement;
    const rect = surface.getBoundingClientRect();
    this.dispatch({
      kind: 'wheel',
      deltaY: event.deltaY,
      ndcX: ((event.clientX - rect.left) / rect.width) * 2 - 1,
      ndcY: 1 - ((event.clientY - rect.top) / rect.height) * 2,
    });
  };

  private handleMouseUp = (event: MouseEvent) => {
    if (!this.world.replay.takesDeviceInput) return;
    this.dispatch({
      kind: 'button',
      button: event.button,
      down: false,
      x: event.clientX,
      y: event.clientY,
    });
  };

  // A touch or pen press is the left button: a drag turns the camera, a tap clicks. A second
  // finger turns the gesture into a pinch, which zooms and ends the turn. The mouse keeps its
  // own events, because a mouse button pressed while another is held arrives as a
  // pointermove, not a pointerdown.
  private handlePointerDown = (event: PointerEvent) => {
    if (event.pointerType === 'mouse') return;
    if (!this.world.replay.takesDeviceInput) return;
    if (!isSceneSurfaceEvent(event)) return;
    // Suppresses the compatibility mouse events, which would press the button a second time
    event.preventDefault();
    const { clientX: x, clientY: y } = event;
    if (event.isPrimary) {
      this.touchPointer = event.pointerId;
      this.primaryAt = [x, y];
      this.dispatch({ kind: 'button', button: 0, down: true, x, y });
      return;
    }
    if (this.touchPointer === undefined || this.pinch) return;
    const first = this.primaryAt;
    const second: [number, number] = [x, y];
    this.pinch = {
      ids: [this.touchPointer, event.pointerId],
      points: [first, second],
      spacing: Math.hypot(second[0] - first[0], second[1] - first[1]),
    };
    // The turn ends without a click; the primary finger now only pinches
    this.touchPointer = undefined;
    this.dispatch({ kind: 'button', button: 0, down: false, x, y, cancelled: true });
  };

  private handlePointerMove = (event: PointerEvent) => {
    if (event.isPrimary) this.primaryAt = [event.clientX, event.clientY];
    const pinch = this.pinch;
    if (pinch) {
      const index = pinch.ids.indexOf(event.pointerId);
      if (index < 0) return;
      pinch.points[index] = [event.clientX, event.clientY];
      const [a, b] = pinch.points;
      const spacing = Math.hypot(b[0] - a[0], b[1] - a[1]);
      // Fingers spreading bring the camera closer
      if (pinch.spacing > 0 && spacing > 0 && this.world.replay.takesDeviceInput) {
        this.dispatch({ kind: 'pinch', factor: pinch.spacing / spacing });
      }
      pinch.spacing = spacing;
      return;
    }
    if (event.pointerId !== this.touchPointer) return;
    if (!this.world.replay.takesDeviceInput) return;
    this.dispatch({ kind: 'move', x: event.clientX, y: event.clientY });
  };

  // A cancelled touch (the system took the gesture) releases without clicking. A finger lifted
  // from a pinch ends it; the one left down turns nothing until it is lifted too.
  private handlePointerUp = (event: PointerEvent) => {
    if (this.pinch?.ids.includes(event.pointerId)) {
      this.pinch = undefined;
      return;
    }
    if (event.pointerId !== this.touchPointer) return;
    this.touchPointer = undefined;
    if (!this.world.replay.takesDeviceInput) return;
    this.dispatch({
      kind: 'button',
      button: 0,
      down: false,
      x: event.clientX,
      y: event.clientY,
      cancelled: event.type === 'pointercancel',
    });
  };

  private handlePointerLockChange = () => {
    if (!this.world.replay.takesDeviceInput) return;
    const locked = document.pointerLockElement === this.rootElement;
    this.dispatch({ kind: 'lock', locked });

    if (locked) {
      console.log('Pointer locked - FPS/Free controls enabled');
    } else {
      console.log('Pointer unlocked - Click canvas to enable FPS/Free controls, or use Orbit mode');
    }
  };

  private handlePointerLockError = () => {
    console.error('Pointer lock failed');
    if (!this.world.replay.takesDeviceInput) return;
    this.dispatch({ kind: 'lock', locked: false });
  };

  private dispatch(action: InputAction): void {
    this.world.replay.input(action);
    this.apply(action);
  }

  // What an action does to the input state: the same whether a device or a log made it
  private readonly apply = (action: InputAction): void => {
    switch (action.kind) {
      case 'key': {
        const key = action.action as Action3D;
        if (!(key in this.keyState)) return;
        this.keyState[key] = action.down;
        this.updateKeyboardState();
        if (action.down && !action.repeat) this.addPress(key);
        return;
      }
      case 'look':
        this.updateMouseDelta(action.dx, action.dy);
        return;
      case 'move':
        this.updateMousePosition(action.x, action.y);
        return;
      case 'button':
        if (action.down) this.pressButton(action.button, action.x, action.y);
        else {
          if (action.cancelled) this.pressedAt = undefined;
          this.releaseButton(action.button, action.x, action.y);
        }
        return;
      case 'lock':
        this.isPointerLocked = action.locked;
        this.updatePointerLockState();
        return;
      case 'wheel':
        for (const entity of this.inputEntities) {
          entity
            .tryGetComponent(Input3DComponent)
            ?.addWheel(action.deltaY, action.ndcX, action.ndcY);
        }
        return;
      case 'pinch':
        for (const entity of this.inputEntities) {
          entity.tryGetComponent(Input3DComponent)?.addPinch(action.factor);
        }
        return;
    }
  };

  private pressButton(button: number, x: number, y: number): void {
    if (button === 0) {
      if (this.isPointerLocked) this.addPress('click');
      else this.pressedAt = [x, y];
    }
    this.mouseButtons.add(button);
    this.updateMouseButtons();

    // Initialize mouse position for orbit mode
    if (!this.isPointerLocked) {
      this.initializeMousePosition(x, y);
    }
  }

  private releaseButton(button: number, x: number, y: number): void {
    if (button === 0 && this.pressedAt) {
      const [px, py] = this.pressedAt;
      this.pressedAt = undefined;
      if (Math.hypot(x - px, y - py) <= CLICK_SLOP) this.addPress('click');
    }
    this.mouseButtons.delete(button);
    this.updateMouseButtons();
  }

  private updateKeyboardState(): void {
    for (const entity of this.inputEntities) {
      const inputComponent = entity.getComponent<Input3DComponent>(Input3DComponent.componentName);
      if (inputComponent) {
        inputComponent.setState({
          forward: this.keyState.forward,
          backward: this.keyState.backward,
          left: this.keyState.left,
          right: this.keyState.right,
          up: this.keyState.up,
          down: this.keyState.down,
          sprint: this.keyState.sprint,
          walk: this.keyState.walk,
          skill: this.keyState.skill,
          ultimate: this.keyState.ultimate,
          comboSkill: this.keyState.comboSkill,
        });
      }
    }
  }

  private updateMouseDelta(deltaX: number, deltaY: number): void {
    for (const entity of this.inputEntities) {
      const inputComponent = entity.getComponent<Input3DComponent>(Input3DComponent.componentName);
      if (inputComponent) {
        // Accumulate mouse delta instead of overwriting
        const currentState = inputComponent.getState();
        inputComponent.setState({
          mouseDeltaX: currentState.mouseDeltaX + deltaX,
          mouseDeltaY: currentState.mouseDeltaY + deltaY,
        });
      }
    }
  }

  // A press is asked of the simulation (PlayerControlSystem), which does not run while the
  // world's time is stopped: one made then would otherwise wait and act on resume
  private addPress(press: Input3DPress): void {
    if (this.world.isTimeStopped()) return;
    for (const entity of this.inputEntities) {
      entity.getComponent<Input3DComponent>(Input3DComponent.componentName)?.addPress(press);
    }
  }

  private updateMouseButtons(): void {
    for (const entity of this.inputEntities) {
      const inputComponent = entity.getComponent<Input3DComponent>(Input3DComponent.componentName);
      if (inputComponent) {
        inputComponent.setState({
          mouseButtons: new Set(this.mouseButtons),
        });
      }
    }
  }

  private updatePointerLockState(): void {
    for (const entity of this.inputEntities) {
      const inputComponent = entity.getComponent<Input3DComponent>(Input3DComponent.componentName);
      if (inputComponent) {
        inputComponent.setState({
          isMouseLocked: this.isPointerLocked,
        });
      }
    }
  }

  // The active camera locks the cursor, unless the cursor key holds it free
  private wantsLock(): boolean {
    return this.shouldLockPointer() && !this.keyState.cursor;
  }

  private requestLock(): void {
    // Refused without a recent gesture; pointerlockerror reports it, and the next press on
    // the scene asks again
    this.rootElement.requestPointerLock()?.catch?.(() => undefined);
  }

  /**
   * Check if any active camera requires pointer lock
   */
  private shouldLockPointer(): boolean {
    // Find active camera entities
    const activeCameras = this.world.getEntitiesWithComponents([
      Camera3DComponent,
      CameraControlComponent,
      ActiveCameraTag,
    ]);

    for (const camera of activeCameras) {
      const control = camera.getComponent<CameraControlComponent>(
        CameraControlComponent.componentName,
      );
      if (control) {
        const mode = control.getMode();
        // FPS and Free modes require pointer lock; a follow camera when its config asks
        if (mode === 'fps' || mode === 'free') {
          return true;
        }
        if (mode === 'follow' && control.getFollowConfig()?.lockPointer) {
          return true;
        }
      }
    }

    return false;
  }

  /**
   * Initialize mouse position for orbit mode
   */
  private initializeMousePosition(clientX: number, clientY: number): void {
    for (const entity of this.inputEntities) {
      const inputComponent = entity.getComponent<Input3DComponent>(Input3DComponent.componentName);
      if (inputComponent) {
        inputComponent.setState({
          lastMouseX: clientX,
          lastMouseY: clientY,
        });
      }
    }
  }

  /**
   * Update mouse position for orbit mode
   */
  private updateMousePosition(clientX: number, clientY: number): void {
    for (const entity of this.inputEntities) {
      const inputComponent = entity.getComponent<Input3DComponent>(Input3DComponent.componentName);
      if (inputComponent) {
        // For orbit mode, we need to track mouse position and calculate delta
        const currentState = inputComponent.getState();
        const deltaX = clientX - currentState.lastMouseX;
        const deltaY = clientY - currentState.lastMouseY;

        inputComponent.setState({
          mouseDeltaX: currentState.mouseDeltaX + deltaX,
          mouseDeltaY: currentState.mouseDeltaY + deltaY,
          lastMouseX: clientX,
          lastMouseY: clientY,
        });
      }
    }
  }

  update(_deltaTime: number): void {
    // Mouse delta clearing is now handled by Transform3DSystem after processing
    // to avoid double clearing which was causing mouse rotation issues

    // The lock follows the active camera: given up once it no longer asks for it (a camera
    // mode left), taken as it starts asking. Taking it may be refused without a gesture;
    // then the next press on the scene takes it.
    if (!this.world.replay.takesDeviceInput) return;
    const wanted = this.wantsLock();
    if (this.isPointerLocked && !wanted) document.exitPointerLock();
    if (wanted && !this.lockWanted && !this.isPointerLocked) this.requestLock();
    this.lockWanted = wanted;
  }
}
