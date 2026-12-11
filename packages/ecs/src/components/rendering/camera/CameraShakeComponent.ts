import type { vec3 } from 'gl-matrix';
import type { CameraImpulse } from '@animation/camera/impulse';
import { Component } from '../../../core/ecs/Component';

/** A shake under way: seconds into it, where along a noise it started, where it was set off. */
export interface RunningImpulse {
  impulse: CameraImpulse;
  age: number;
  start: number;
  // Null: it shakes the view wherever the camera is
  origin: vec3 | null;
}

/** The shakes a camera is under (CameraShakeSystem plays them on its view). */
export class CameraShakeComponent extends Component {
  static componentName = 'CameraShakeComponent';

  running: RunningImpulse[] = [];

  constructor() {
    super('CameraShakeComponent');
  }

  reset(): void {
    super.reset();
    this.running = [];
  }
}
