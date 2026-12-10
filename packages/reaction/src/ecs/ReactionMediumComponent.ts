import { Component } from '@ecs/core/ecs/Component';
import type { Contact } from '../core/contact';
import type { FlameExposure } from '../core/flame';
import type { GasVolume } from '../core/gas';
import type { Medium } from '../core/medium';
import type { Rules } from '../core/rules';
import type { ReactiveBodyComponent } from './ReactiveBodyComponent';

export interface ReactionMediumProps {
  rules: Rules;
  medium: Medium;
}

/** Two reactive bodies touching. */
export interface BodyContact extends Contact {
  a: ReactiveBodyComponent;
  b: ReactiveBodyComponent;
  // What crossed in the system's last update, as rates into `a`: W of heat, kg/s of liquid
  heat?: number;
  liquid?: number;
}

/** A body standing in or near another body's flame. */
export interface BodyExposure extends FlameExposure {
  source: ReactiveBodyComponent;
  target: ReactiveBodyComponent;
  // W the target took from the flame in the system's last update
  heat?: number;
}

/** The walls around an enclosed gas: their temperature (K) and W/K through them. */
export interface Enclosure {
  temperature: number;
  conductance: number;
}

/**
 * The reaction world of a scene, on one entity: the rules every reactive body runs by and the
 * medium they sit in. With `gas` set the medium is that finite volume of gas: the system
 * samples it into `medium` and settles every body's exchange with it. Without, `medium` is a
 * boundless reservoir whose values are whatever was written into it.
 */
export class ReactionMediumComponent extends Component {
  static componentName = 'ReactionMedium';

  rules: Rules;
  medium: Medium;
  // Simulated seconds per second: heat moves slowly at human scale
  timeScale = 1;
  paused = false;
  contacts: BodyContact[] = [];
  exposures: BodyExposure[] = [];
  gas: GasVolume | undefined = undefined;
  enclosure: Enclosure = { temperature: 293.15, conductance: 0 };
  // Where the liquid that condenses out of the gas falls
  basin: ReactiveBodyComponent | undefined = undefined;

  constructor(props: ReactionMediumProps) {
    super(ReactionMediumComponent.componentName);
    this.rules = props.rules;
    this.medium = props.medium;
  }
}
