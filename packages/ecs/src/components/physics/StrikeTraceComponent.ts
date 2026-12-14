import { Component } from '../../core/ecs/Component';
import type { Vec3 } from '../../types/types';

export type Quat = [number, number, number, number];

/**
 * A volume something struck with, world units: a blade's slab (the quad `corners` in order around
 * it, `thickness` either side); a box spanning `size` about `center`; a cylinder standing on
 * `base`, `height` tall, between `inner` and `radius` round, the sector of it `angle` radians wide
 * about its forward (+z) when given; a ball about `center`. A box and a cylinder are turned by
 * `rotation` (a quaternion, x y z w) about their place.
 */
export type StrikeVolume =
  | { kind: 'slab'; corners: [Vec3, Vec3, Vec3, Vec3]; thickness: number }
  | { kind: 'box'; center: Vec3; rotation: Quat; size: Vec3 }
  | {
      kind: 'cylinder';
      base: Vec3;
      rotation: Quat;
      radius: number;
      inner: number;
      height: number;
      angle?: number;
    }
  | { kind: 'ball'; center: Vec3; radius: number };

/**
 * What drew a strike volume, each shown or hidden on its own: a blade's sweep, a move's hit area
 * by its data (on the caster's root, or on a frame the data does not name), a blast, a kick.
 */
export const STRIKE_CATEGORIES = ['sweep', 'hitArea', 'hitAreaUnknown', 'blast', 'kick'] as const;
export type StrikeCategory = (typeof STRIKE_CATEGORIES)[number];

/**
 * A strike volume left drawn in the world (StrikeViewSystem): what it is and what drew it, how
 * long ago it was dealt (seconds), and how opaque it was drawn when new. A blade's sweep is one
 * trail for its whole strike (`strike`, the sweep's number): every frame's slabs join its mesh,
 * and it is as old as its last.
 */
export class StrikeTraceComponent extends Component {
  static componentName = 'StrikeTrace';

  volume: StrikeVolume | undefined = undefined;
  category: StrikeCategory = 'sweep';
  age = 0;
  opacity = 0;
  strike: number | undefined = undefined;

  constructor(props: { volume: StrikeVolume; category: StrikeCategory; opacity: number }) {
    super(StrikeTraceComponent.componentName);
    this.volume = props.volume;
    this.category = props.category;
    this.opacity = props.opacity;
  }

  recreate(props: { volume: StrikeVolume; category: StrikeCategory; opacity: number }): void {
    this.reset();
    this.volume = props.volume;
    this.category = props.category;
    this.opacity = props.opacity;
  }

  reset(): void {
    super.reset();
    this.volume = undefined;
    this.category = 'sweep';
    this.age = 0;
    this.opacity = 0;
    this.strike = undefined;
  }
}
