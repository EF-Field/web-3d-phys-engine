import type { HumanBone } from '@animation/humanoid/humanoid';
import { Component } from '../../core/ecs/Component';

/**
 * A limb a body strikes with: the segment from bone `from` to bone `to`, on past `to` by `reach`
 * times their distance (the fist beyond the wrist), `radius` m thick.
 */
export interface StrikingLimb {
  from: HumanBone;
  to: HumanBone;
  reach: number;
  radius: number;
}

export interface StrikingLimbsProps {
  limbs: StrikingLimb[];
  // Of the body's mass, how much each limb strikes with
  share: number;
}

/**
 * The limbs of a humanoid that strike in its sweeps while it holds no drawn weapon: a fist
 * fight's arms. MotionEffectSystem sweeps each as it does a blade, from where it was last frame
 * to where it is now, while it swings fast; it keeps their ends in world space for that.
 */
export class StrikingLimbsComponent extends Component {
  static componentName = 'StrikingLimbs';

  limbs: StrikingLimb[] = [];
  share = 0;
  // World positions of each limb's ends last frame (6 a limb), and whether they hold them
  previous = new Float32Array(0);
  primed = false;
  // The skeleton nodes of each limb's bones (2 a limb, -1 for none), from the entity's humanoid
  // binding once it has one
  nodes: Int32Array | undefined = undefined;

  constructor(props: StrikingLimbsProps) {
    super(StrikingLimbsComponent.componentName);
    this.assign(props);
  }

  recreate(props: StrikingLimbsProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.limbs = [];
    this.share = 0;
    this.previous = new Float32Array(0);
    this.primed = false;
    this.nodes = undefined;
  }

  private assign(props: StrikingLimbsProps): void {
    this.limbs = props.limbs.map((limb) => ({ ...limb }));
    this.share = props.share;
    this.previous = new Float32Array(6 * this.limbs.length);
  }
}
