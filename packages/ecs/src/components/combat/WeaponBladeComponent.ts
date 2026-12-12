import { Component } from '../../core/ecs/Component';
import type { Vec3 } from '../../types/types';

export interface WeaponBladeProps {
  // The entity wielding it, whose sweeps it deals (CastEffectsComponent)
  host: string;
  // The node of the weapon's pose that carries it, undefined for the weapon itself
  node?: number;
  // The blade's ends and half width in that frame, metres
  from: Vec3;
  to: Vec3;
  radius: number;
  // Its flat side's normal (unit, model space) and its thickness along it, metres: edge first
  // it meets the air with its thickness, flat first with its width
  normal: Vec3;
  thickness: number;
}

/**
 * The striking part of a held weapon: a segment of its model, thickened. While its wielder has
 * a sweep on, MotionEffectSystem deals what the blade passes through between two frames: the
 * loose props it hits and the air it pushes. It keeps the blade's ends in world space from the
 * last frame for that.
 */
export class WeaponBladeComponent extends Component {
  static componentName = 'WeaponBlade';

  host = '';
  node: number | undefined = undefined;
  from: Vec3 = [0, 0, 0];
  to: Vec3 = [0, 0, 0];
  radius = 0;
  normal: Vec3 = [0, 0, 1];
  thickness = 0;
  // World positions of `from` and `to` last frame, and whether they hold them
  previous = new Float32Array(6);
  primed = false;

  constructor(props: WeaponBladeProps) {
    super(WeaponBladeComponent.componentName);
    this.assign(props);
  }

  recreate(props: WeaponBladeProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.host = '';
    this.node = undefined;
    this.from = [0, 0, 0];
    this.to = [0, 0, 0];
    this.radius = 0;
    this.normal = [0, 0, 1];
    this.thickness = 0;
    this.previous.fill(0);
    this.primed = false;
  }

  private assign({ host, node, from, to, radius, normal, thickness }: WeaponBladeProps): void {
    this.host = host;
    this.node = node;
    this.from = from;
    this.to = to;
    this.radius = radius;
    this.normal = normal;
    this.thickness = thickness;
    this.primed = false;
  }
}
