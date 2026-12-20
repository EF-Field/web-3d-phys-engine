import { Component } from '@ecs/core/ecs/Component';

/**
 * What a press is counted for: a key of the state above, or `click`, a left-button press on
 * the scene: as it goes down while the cursor is locked (no drag of the camera is possible
 * then), else released about where it went down (as opposed to a drag of the camera).
 */
export type Input3DPress =
  | 'forward'
  | 'backward'
  | 'left'
  | 'right'
  | 'up'
  | 'down'
  | 'sprint'
  | 'walk'
  | 'skill'
  | 'ultimate'
  | 'comboSkill'
  | 'cursor'
  | 'click';

export interface Input3DState {
  // move control (WASD + Space/C)
  forward: boolean;
  backward: boolean;
  left: boolean;
  right: boolean;
  up: boolean; // Space - up/jump
  down: boolean; // C - down/crouch

  // mouse control
  mouseDeltaX: number;
  mouseDeltaY: number;
  mouseButtons: Set<number>;
  lastMouseX: number; // For orbit mode mouse tracking
  lastMouseY: number; // For orbit mode mouse tracking

  // other controls
  sprint: boolean; // Shift - sprint
  walk: boolean; // Ctrl - walk
  skill: boolean; // E - skill
  ultimate: boolean; // Q - ultimate skill
  comboSkill: boolean; // R - combo skill

  // mouse locked state
  isMouseLocked: boolean;
}

/** The wheel's turn over the scene: `deltaY` in pixels, the cursor in device coordinates. */
export interface Input3DWheel {
  deltaY: number;
  ndcX: number;
  ndcY: number;
}

// a FPS style input component
export class Input3DComponent extends Component {
  static componentName = 'Input3D';

  // The presses the events delivered, until taken: a frame that samples the held state alone
  // misses a press let go before it
  private presses = new Set<Input3DPress>();
  // The factor a pinch scales the camera's distance by since it was last taken
  private pinch = 1;
  // The wheel turned since the camera last took it: the sum of its steps and where the cursor
  // was at the last, in normalized device coordinates
  private wheel: Input3DWheel | undefined;

  private state: Input3DState = {
    forward: false,
    backward: false,
    left: false,
    right: false,
    up: false,
    down: false,
    mouseDeltaX: 0,
    mouseDeltaY: 0,
    mouseButtons: new Set(),
    lastMouseX: 0,
    lastMouseY: 0,
    sprint: false,
    walk: false,
    skill: false,
    ultimate: false,
    comboSkill: false,
    isMouseLocked: false,
  };

  constructor() {
    super('Input3D');
  }

  getState(): Input3DState {
    return {
      ...this.state,
      mouseButtons: new Set(this.state.mouseButtons),
    };
  }

  setState(newState: Partial<Input3DState>): void {
    this.state = { ...this.state, ...newState };
    // console.log('Input3DComponent setState', JSON.stringify(this.state, null, 2));
  }

  isMoving(): boolean {
    return (
      this.state.forward ||
      this.state.backward ||
      this.state.left ||
      this.state.right ||
      this.state.up ||
      this.state.down
    );
  }

  getMoveDirection(): [number, number, number] {
    let right = 0,
      up = 0,
      forward = 0;

    if (this.state.forward) forward += 1;
    if (this.state.backward) forward -= 1;
    if (this.state.right) right += 1;
    if (this.state.left) right -= 1;
    if (this.state.up) up += 1;
    if (this.state.down) up -= 1;

    return [right, up, forward];
  }

  getMouseDelta(): [number, number] {
    return [this.state.mouseDeltaX, this.state.mouseDeltaY];
  }

  clearMouseDelta(): void {
    this.state.mouseDeltaX = 0;
    this.state.mouseDeltaY = 0;
  }

  addPress(press: Input3DPress): void {
    this.presses.add(press);
  }

  /** What was pressed since the last call; each press is taken once. */
  takePresses(): ReadonlySet<Input3DPress> {
    const presses = this.presses;
    this.presses = new Set();
    return presses;
  }

  addPinch(factor: number): void {
    this.pinch *= factor;
  }

  /** The distance factor pinched since the last call: below 1 brings the camera closer. */
  takePinch(): number {
    const pinch = this.pinch;
    this.pinch = 1;
    return pinch;
  }

  addWheel(deltaY: number, ndcX: number, ndcY: number): void {
    this.wheel = { deltaY: (this.wheel?.deltaY ?? 0) + deltaY, ndcX, ndcY };
  }

  /** How far the wheel turned since the last call, or undefined if it did not. */
  takeWheel(): Input3DWheel | undefined {
    const wheel = this.wheel;
    this.wheel = undefined;
    return wheel;
  }

  getMoveSpeedMultiplier(): number {
    return this.state.sprint ? 4.0 : 1.0;
  }

  reset(): void {
    super.reset();
    this.presses.clear();
    this.pinch = 1;
    this.wheel = undefined;
    this.state = {
      forward: false,
      backward: false,
      left: false,
      right: false,
      up: false,
      down: false,
      mouseDeltaX: 0,
      mouseDeltaY: 0,
      mouseButtons: new Set(),
      lastMouseX: 0,
      lastMouseY: 0,
      sprint: false,
      walk: false,
      skill: false,
      ultimate: false,
      comboSkill: false,
      isMouseLocked: false,
    };
  }
}
