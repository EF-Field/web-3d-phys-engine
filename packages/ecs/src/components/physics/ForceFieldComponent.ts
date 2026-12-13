import type { Physics } from '@physics';
import { Component } from '../../core/ecs/Component';

const EMPTY: Physics.Volume.Shape = { kind: 'sphere', center: [0, 0, 0], radius: 0 };
const STILL: Physics.Field.Law = { kind: 'uniform', acceleration: [0, 0, 0] };

export interface ForceFieldProps {
  // World units, about its entity's position: the place the field fills
  region: Physics.Volume.Shape;
  // SI (m/s², metres): how it accelerates what it reaches; a radial law's source is its
  // entity's position
  law: Physics.Field.Law;
  // 1/s the motion of every mass within dies away at where the law has its full strength; less
  // where a law that falls off has faded (Physics.Field.fade)
  damping: number;
  // Seconds after it is laid before it acts
  delay?: number;
  // Seconds: once it acts, it acts for the first `on` of every `period` and not at all for the
  // rest; without, or with a period of 0, it acts throughout
  pulse?: ForceFieldPulse;
}

export interface ForceFieldPulse {
  period: number;
  on: number;
}

/**
 * A force field laid in the world, an entity of its own (createForceFieldEntity): within its
 * region every mass it reaches — the air and every loose prop, however they lie, the bottom of a
 * heap as much as its top — is accelerated by its law, a force per unit mass like gravity's (a
 * plane field's the same everywhere, a radial one's along the line from its source), and its
 * motion dies away at `damping`, from `delay` seconds after it is laid (its age is its
 * LifecycleComponent's) to the end of its lifetime, and when it pulses only in each pulse: between
 * them it is not there, and what it gathered falls apart. The air takes only the damping: a
 * conservative field over a body of still air is held by the pressure it raises. A law that
 * converges gathers what it lifts about its source until the field ends. A body force, not a
 * wind: nothing in the field shields what lies behind it. Characters are not reached. Fields add
 * up: two laid in one place are their two laws at once. It stays where it was laid until its
 * lifetime ends.
 */
export class ForceFieldComponent extends Component {
  static componentName = 'ForceField';

  region: Physics.Volume.Shape = EMPTY;
  law: Physics.Field.Law = STILL;
  damping = 0;
  delay = 0;
  pulse: ForceFieldPulse | undefined = undefined;

  constructor(props: ForceFieldProps) {
    super(ForceFieldComponent.componentName);
    this.assign(props);
  }

  recreate(props: ForceFieldProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.region = EMPTY;
    this.law = STILL;
    this.damping = 0;
    this.delay = 0;
    this.pulse = undefined;
  }

  private assign(props: ForceFieldProps): void {
    this.region = structuredClone(props.region);
    this.law = structuredClone(props.law);
    this.damping = props.damping;
    this.delay = props.delay ?? 0;
    this.pulse = props.pulse && props.pulse.period > 0 ? { ...props.pulse } : undefined;
  }
}
