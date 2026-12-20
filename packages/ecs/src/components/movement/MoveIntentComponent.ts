import { Component } from '../../core/ecs/Component';

export type Gait = 'walk' | 'run' | 'sprint';

/**
 * Where an entity wants to go this frame, whoever decides it (the player's input, later an
 * AI): a direction on the ground plane, in world space, whose length — at most 1 — is the share
 * of the gait's speed it asks for. CharacterMovementSystem turns it into motion.
 */
export class MoveIntentComponent extends Component {
  static componentName = 'MoveIntent';

  // World x / z
  readonly direction: [number, number] = [0, 0];
  gait: Gait = 'run';
  // The gait's speed is scaled by this: a follower catching up with its slot goes faster
  speedScale = 1;
  // Asks for a jump this frame: an edge, not a held key
  jump = false;
  // Ask for the next normal attack, the skill, the ultimate, the combo skill or a dodge this frame: edges
  attack = false;
  skill = false;
  ultimate = false;
  comboSkill = false;
  dodge = false;
  // A direction key went down this frame: an edge (held keys keep `direction`, not this)
  steer = false;
  // World x / z of the way to face while standing (a tapped direction, later what an AI looks
  // at); zero for no preference
  readonly face: [number, number] = [0, 0];

  // World x / z of the way its eyes are held on: its casts go that way, and its body never turns
  // further from it than a head turns (systems/movement/facing.ts). Zero: the eyes are free, the
  // body faces the way it goes
  readonly aim: [number, number] = [0, 0];

  constructor() {
    super(MoveIntentComponent.componentName);
  }

  /** Whether it asks the entity to go or do anything; the ways to face and to look do not count. */
  asksAnything(): boolean {
    return (
      this.direction[0] !== 0 ||
      this.direction[1] !== 0 ||
      this.jump ||
      this.attack ||
      this.skill ||
      this.ultimate ||
      this.comboSkill ||
      this.dodge ||
      this.steer
    );
  }

  recreate(): void {
    this.reset();
  }

  reset(): void {
    super.reset();
    this.direction[0] = 0;
    this.direction[1] = 0;
    this.gait = 'run';
    this.speedScale = 1;
    this.jump = false;
    this.attack = false;
    this.skill = false;
    this.ultimate = false;
    this.comboSkill = false;
    this.dodge = false;
    this.steer = false;
    this.face[0] = 0;
    this.face[1] = 0;
    this.aim[0] = 0;
    this.aim[1] = 0;
  }
}
