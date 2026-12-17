import type { Physics } from '@physics';
import { Component } from '../../core/ecs/Component';

const STILL: Physics.Wind.Motor = {
  kind: 'ball',
  speed: 0,
  ramp: 0,
  inward: false,
  radius: 0,
  angle: 0,
};

export interface WindMotorProps {
  // SI
  motor: Physics.Wind.Motor;
  // The way it faces along the ground, a unit (x, z)
  forward: readonly [number, number];
  // The playing effect that carries it, and which of its motors it is (VfxEffect.windMotors)
  carrier?: { effect: string; index: number };
}

/**
 * A wind running in the world, an entity of its own where its Transform3D is: the air its motor
 * moves (Physics.Wind.Motor) is added to the air the loose props lie and fly in, for as long as
 * the entity is there. One laid on its own (createWorldEffect `wind`) stays where it was laid
 * until its LifecycleComponent's time is up; one a playing effect carries is moved, resized and
 * removed with it by EffectWindSystem.
 */
export class WindMotorComponent extends Component {
  static componentName = 'WindMotor';

  motor: Physics.Wind.Motor = STILL;
  forward: [number, number] = [0, 1];
  carrier: { effect: string; index: number } | undefined = undefined;

  constructor(props: WindMotorProps) {
    super(WindMotorComponent.componentName);
    this.assign(props);
  }

  recreate(props: WindMotorProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.motor = STILL;
    this.forward = [0, 1];
    this.carrier = undefined;
  }

  private assign({ motor, forward, carrier }: WindMotorProps): void {
    this.motor = { ...motor };
    this.forward = [forward[0], forward[1]];
    this.carrier = carrier && { ...carrier };
  }
}
