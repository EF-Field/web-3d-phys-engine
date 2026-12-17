import { Component } from '../../core/ecs/Component';

/** The graph parameters a character's movement drives; a name left out is not driven. */
export interface LocomotionAnimParams {
  // Float: the ground speed, in the CharacterMovementComponent's units/s
  speed?: string;
  // Float: the code's own pace (CharacterMovementComponent.velocity's length), what the
  // character goes on at once the clips no longer carry it, units/s
  pace?: string;
  // Bool: moving faster than the asked gait (its speed, by the intent's speed scale): the code
  // is bringing the character down to a slower gait asked
  slowing?: string;
  // Float: how far the character leans into the turn it is making, -1 fully to the right, 1 to
  // the left (MovementTuning.lean); 0 without a lean of the tuning's
  lean?: string;
  // Bool: whether the intent asks to move at all
  moving?: string;
  // Float: the asked direction's angle from the facing, radians in (-π, π], positive to the
  // left (counter-clockwise seen from above); 0 while not moving
  turn?: string;
  // Bool: moving another way than the body faces (systems/movement/facing.ts), and whether that is
  // more backward than not; `turn` is 0 meanwhile
  strafing?: string;
  backing?: string;
  // Float: the share of the steps to the side (-1 fully to the right, 1 to the left) and, of the
  // rest, backward (0..1), by the ground speed over the strafe speed
  side?: string;
  back?: string;
  // Float: the asked gait as the clips number it (their GaitMark curve): walk 1, run 2, sprint 3
  gait?: string;
  // Bool: from the asked jump until the character lands
  jumping?: string;
  // Bool: in the air without a jump (off an edge), dropped further than a bump, until the
  // character lands
  falling?: string;
  // Bool: in the air higher above the ground than LocomotionAnimSystem's HIGH_JUMPS times
  // the character's jump height
  high?: string;
  // The turn on the spot toward the way to face (MoveIntentComponent.face)
  turnInPlace?: TurnInPlaceParams;
  // Bool: an attack / a skill is asked and waits for the graph to take it: raised by the
  // intent's edge, held until the graph's state changes (the asked state entered, or another
  // that drops the ask)
  attack?: string;
  skill?: string;
  ultimate?: string;
  comboSkill?: string;
  // Bool: a dodge is asked, held the same way; a dodge on the move turns the character to the
  // way asked as the graph enters it
  dodge?: string;
  // Bool: a direction key was pressed (MoveIntentComponent.steer) since the graph's state began
  steer?: string;
}

/**
 * A turn on the spot plays in one of two alternating states, so a turn can follow a turn
 * that is still fading out: the one entered next reads its own angle while the other's stays
 * where it was.
 */
export interface TurnInPlaceParams {
  // Float: the way to face's angle from the facing now, radians in (-π, π], positive to the
  // left; 0 without a way to face
  face: string;
  // Float: the angle each of the two turn states turns by, radians, positive to the left; it
  // follows `face` while its turn may still take a new angle (the clips' isDuringNewTurnInsitu
  // curve), then holds
  angleA: string;
  angleB: string;
  // Bool: the turn last entered is A's; the next one enters B's
  onA: string;
  // Bool: the way to face moved on faster than the turn under way can reach it; another
  // turn should follow
  again: string;
}

export interface LocomotionAnimProps {
  params: LocomotionAnimParams;
  // The graph's states that play on an action begun in another state (its later parts), by
  // that state: moving into one goes on with the action, so it neither takes nor drops an ask
  continues?: Readonly<Record<string, string>>;
  // Seconds into a graph state, on its clock, before the player's keys reach the character
  // again (an action that may not be cut short at first: a key skill's exclusive time); past
  // them a direction held asks to leave the state as a press does
  holds?: Readonly<Record<string, number>>;
}

/**
 * Which parameters of the entity's animation graph its movement drives (LocomotionAnimSystem):
 * the graph is written against its own parameter names, the movement knows none of them.
 */
export class LocomotionAnimComponent extends Component {
  static componentName = 'LocomotionAnim';

  params: LocomotionAnimParams = {};
  continues: Readonly<Record<string, string>> = {};
  holds: Readonly<Record<string, number>> = {};

  // The turn on the spot as LocomotionAnimSystem last left it: which state the turn under way
  // plays in, the clips' new-turn curve, the angle the turn set out to turn by (radians, its
  // size) and the way to face's heading (radians; undefined without one)
  turnOnA = false;
  turnWindow = 0;
  turnAngle = 0;
  faceYaw: number | undefined = undefined;
  // The lean as it eases toward the turn's (LocomotionAnimParams.lean)
  lean = 0;
  // The asks waiting for the graph, and the graph's state when last seen (the state an action
  // began in, while it plays on in another)
  attackAsked = false;
  skillAsked = false;
  ultimateAsked = false;
  comboSkillAsked = false;
  dodgeAsked = false;
  // The way a dodge asked on the ground goes (radians); undefined without one
  dodgeYaw: number | undefined = undefined;
  steered = false;
  graphState: string | undefined = undefined;

  constructor(props: LocomotionAnimProps) {
    super(LocomotionAnimComponent.componentName);
    this.params = { ...props.params };
    this.continues = { ...props.continues };
    this.holds = { ...props.holds };
  }

  recreate(props: LocomotionAnimProps): void {
    this.reset();
    this.params = { ...props.params };
    this.continues = { ...props.continues };
    this.holds = { ...props.holds };
  }

  reset(): void {
    super.reset();
    this.params = {};
    this.continues = {};
    this.holds = {};
    this.turnOnA = false;
    this.turnWindow = 0;
    this.turnAngle = 0;
    this.faceYaw = undefined;
    this.lean = 0;
    this.attackAsked = false;
    this.skillAsked = false;
    this.ultimateAsked = false;
    this.comboSkillAsked = false;
    this.dodgeAsked = false;
    this.dodgeYaw = undefined;
    this.steered = false;
    this.graphState = undefined;
  }
}
