import type { Physics } from '@physics';
import { Component } from '../../core/ecs/Component';

export interface ShardsProps {
  count: number;
  // The body they were, gone from the world by now
  of: { id: string; label: string };
  // What broke it: N·s, 0 for what shattered it without a blow, and where it landed, world units
  impulse: number;
  point: Physics.Vec3;
}

/**
 * Marks a field of loose props as the shards of one broken body, `count` of them (ShatterSystem),
 * and says which and how it broke: what drops, sounds or counts for a break reads it here.
 */
export class ShardsComponent extends Component {
  static componentName = 'Shards';

  count = 0;
  of = { id: '', label: '' };
  impulse = 0;
  point: Physics.Vec3 = [0, 0, 0];

  constructor(props: ShardsProps) {
    super(ShardsComponent.componentName);
    this.assign(props);
  }

  recreate(props: ShardsProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.count = 0;
    this.of = { id: '', label: '' };
    this.impulse = 0;
    this.point = [0, 0, 0];
  }

  private assign({ count, of, impulse, point }: ShardsProps): void {
    this.count = count;
    this.of = of;
    this.impulse = impulse;
    this.point = point;
  }
}
