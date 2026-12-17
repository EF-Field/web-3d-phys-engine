import { Component } from '../../core/ecs/Component';
import type { Vec3 } from '../../types/types';
import type { Gait } from './MoveIntentComponent';

export type PerGait = Readonly<Record<Gait, number>>;

/**
 * How a character moves (CharacterMovementSystem): the data's MovementSetting resolved for one
 * character. Lengths are in the entity's own units (its model space), so they hold at any scale the
 * entity is drawn at; times are seconds, angles radians.
 */
export interface MovementTuning {
  // Ground speed of each gait at full intent, units/s
  gaitSpeeds: PerGait;
  // How fast it goes sideways or backward, facing another way than it goes, at most, units/s;
  // none where its clips cannot show it
  strafeSpeed?: number;
  // Toward the asked direction, units/s²
  acceleration: PerGait;
  // Per second: how fast the velocity swings round to the asked direction while asked to move
  friction: PerGait;
  // Without an ask, or above the gait's speed: a constant deceleration (units/s²) plus a drag
  // (per second)
  brakingDeceleration: number;
  brakingFriction: number;
  // The facing eases toward the asked direction with this smooth time (SmoothDampAngle)...
  rotationSmoothTime: PerGait;
  // ...scaled by this curve of the seconds the ask has lasted (none: unscaled)
  rotationSmoothByMoveTime?: (seconds: number) => number;
  // How far a moving character leans into its turn: its facing's turn rate (rad/s) times
  // `scale` (seconds), at most fully, eased toward at the gait's rate (per second). None: upright
  lean?: { scale: number; rate: PerGait };

  // How high a jump climbs and the gravity it rises under; a height of 0 never jumps
  jumpHeight: number;
  gravity: number;
  // Gravity once falling, and at the apex for `apexTime` after it is reached
  fallingGravity: number;
  apexTime: number;
  apexGravity: number;
  maxFallingSpeed: number;
  // Seconds from the asked jump until it leaves the ground
  jumpDelay: number;
  // A jump asked this long before landing is taken on landing
  jumpBufferTime: number;
  // Ground speed a jump leaves along the asked direction, by the gait it is asked in, at most
  // `maxTakeoffSpeed`; none without an asked direction
  takeoffSpeed: PerGait;
  maxTakeoffSpeed: number;
  // In the air the asked direction accelerates the flight up to the gait's air speed
  airMaxSpeed: PerGait;
  airAcceleration: number;
  // Deceleration in the air without an ask, and with one while above the air speed
  airDeceleration: PerGait;
  airSteeringDeceleration: PerGait;
  // The facing turns toward the asked direction at a speed that starts at `initial` on the
  // jump and moves toward `max` (rad/s, rad/s²)
  airTurn: { initial: number; acceleration: number; deceleration: number; max: number };
}

export interface CharacterMovementProps {
  tuning: MovementTuning;
  pivot?: Vec3;
}

const NO_GAIT: PerGait = { walk: 0, run: 0, sprint: 0 };

/** A tuning that never moves: what a pooled component holds until it is given one. */
export const STILL_TUNING: MovementTuning = {
  gaitSpeeds: NO_GAIT,
  acceleration: NO_GAIT,
  friction: NO_GAIT,
  brakingDeceleration: 0,
  brakingFriction: 0,
  rotationSmoothTime: NO_GAIT,
  jumpHeight: 0,
  gravity: 0,
  fallingGravity: 0,
  apexTime: 0,
  apexGravity: 0,
  maxFallingSpeed: 0,
  jumpDelay: 0,
  jumpBufferTime: 0,
  takeoffSpeed: NO_GAIT,
  maxTakeoffSpeed: 0,
  airMaxSpeed: NO_GAIT,
  airAcceleration: 0,
  airDeceleration: NO_GAIT,
  airSteeringDeceleration: NO_GAIT,
  airTurn: { initial: 0, acceleration: 0, deceleration: 0, max: 0 },
};

/**
 * A character moved over the ground by code (CharacterMovementSystem): its velocity
 * approaches the gait's speed along the asked direction and its facing eases toward that
 * direction, by the tuning's rules. A jump leaves the ground after its delay, rises and falls
 * under the tuning's gravities, and is steered through the air until it lands.
 */
export class CharacterMovementComponent extends Component {
  static componentName = 'CharacterMovement';

  tuning: MovementTuning = STILL_TUNING;
  // The model-space point the character stands on: it turns about it and carries it over the
  // ground (a model's origin need not be under its feet)
  readonly pivot: Vec3 = [0, 0, 0];

  // The clips' turn is played this many times over (root motion warp): a turn on the spot
  // animated for 90° or 180° lands on the angle actually asked for
  rootTurnScale = 1;

  // Ground speed, what the clips and the code together carry the character at, units/s
  speed = 0;
  // The code's own velocity, world x / z units/s, whatever share of the travel the clips
  // take: when a clip that carries the character itself (a dash, a stop) hands back, the
  // character goes on at the pace asked, not at the clip's
  readonly velocity: [number, number] = [0, 0];
  // Facing about world up, radians: yaw 0 faces +Z; and its rate in the ease toward the ask
  yaw = 0;
  yawRate = 0;
  // What is left of the turn that brings the cast under way to its aim (MoveIntentComponent.aim),
  // radians, and the last cast seen (SkillCastComponent.cast)
  aimTurn = 0;
  aimedCast = 0;
  // The aim's yaw when last seen: the cast under way is carried round with it
  aimYaw: number | undefined = undefined;
  // The yaw a dodge under way goes along when the body faces another; undefined: the clips' own
  travelYaw: number | undefined = undefined;
  // Seconds the direction has been asked for without a break
  moveTime = 0;
  // World point of the pivot; taken from the transform on the first update
  ground: Vec3 | undefined = undefined;
  // From the asked jump until it lands; off the ground from its takeoff, or from a fall off an
  // edge, which is no jump
  jumping = false;
  airborne = false;
  // Seconds left before a jump leaves the ground; of the apex's own gravity; of a buffered jump
  takeoffIn = 0;
  apexIn = 0;
  jumpBuffered = 0;
  // Height of the pivot above the ground point, its speed up, units and units/s, and the turn
  // speed in the air, rad/s
  height = 0;
  verticalSpeed = 0;
  airTurnSpeed = 0;

  constructor(props: CharacterMovementProps) {
    super(CharacterMovementComponent.componentName);
    this.apply(props);
  }

  recreate(props: CharacterMovementProps): void {
    this.reset();
    this.apply(props);
  }

  reset(): void {
    super.reset();
    this.tuning = STILL_TUNING;
    this.pivot[0] = this.pivot[1] = this.pivot[2] = 0;
    this.rootTurnScale = 1;
    this.speed = 0;
    this.velocity[0] = this.velocity[1] = 0;
    this.yaw = 0;
    this.yawRate = 0;
    this.aimTurn = 0;
    this.aimedCast = 0;
    this.aimYaw = undefined;
    this.travelYaw = undefined;
    this.moveTime = 0;
    this.ground = undefined;
    this.jumping = false;
    this.airborne = false;
    this.takeoffIn = 0;
    this.apexIn = 0;
    this.jumpBuffered = 0;
    this.height = 0;
    this.verticalSpeed = 0;
    this.airTurnSpeed = 0;
  }

  private apply(props: CharacterMovementProps): void {
    this.tuning = props.tuning;
    if (props.pivot) {
      this.pivot[0] = props.pivot[0];
      this.pivot[1] = props.pivot[1];
      this.pivot[2] = props.pivot[2];
    }
  }
}
