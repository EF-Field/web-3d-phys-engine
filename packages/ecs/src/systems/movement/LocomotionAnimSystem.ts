import { CharacterMovementComponent } from '../../components/movement/CharacterMovementComponent';
import {
  LocomotionAnimComponent,
  type TurnInPlaceParams,
} from '../../components/movement/LocomotionAnimComponent';
import { MoveIntentComponent, type Gait } from '../../components/movement/MoveIntentComponent';
import { AnimCurvesComponent } from '../../components/rendering/AnimCurvesComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';
import { endClipOver } from '../../entities/clipPlayback';
import { wrapAngle } from './angles';
import { aimYawOf, facingYaw, strafeAngle } from './facing';
import { OVER_CAP } from './motion';
import type { AnimGraphInstance } from '@animation/graph/program';
import { animatorHash } from '@animation/clip/parameters';
import { Physics } from '@physics';

// The clips' own numbering of the gaits (their GaitMark curve)
const GAIT_MARK: Record<Gait, number> = { walk: 1, run: 2, sprint: 3 };

// The turn-on-the-spot clips' curves: 1 while the turn just entered may still take a new
// angle, then below 0; and the share of the clip's turn played so far, 0 → 1
const NEW_TURN = animatorHash('isDuringNewTurnInsitu');
const TURN_PLAYED = animatorHash('turnAnimRootMotionPercent');
// The rules for a turn under way: another turn follows once the way to face is this much further
// than the turn has left and at least MIN_AGAIN away; while the way to face is still swinging
// faster than SWINGING the clips turn at their own pace, after it the turn is warped to land on it,
// by at most MAX_WARP. SWINGING is a swing of 0.5° a frame at 60 frames a second.
const AGAIN_RATIO = 1.5;
const MIN_AGAIN = (20 * Math.PI) / 180;
const SWINGING = (30 * Math.PI) / 180;
const MAX_WARP = 3;
// How many of its own jump heights above the ground a character is high (the `high` parameter):
// out of reach of a jump from the ground, so only a fall gets there
export const HIGH_JUMPS = 2;
// How many of its own jump heights a character drops in a fall before its animation falls: a
// lesser drop (off a rock's lip, a bump the ground has no support under) is over before it shows
const FALL_JUMPS = 0.25;
// A strafe further off the facing than this goes backward: past the sideways one
const BACKING = (Math.PI * 5) / 8;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/**
 * Feeds each character's movement and intent to the parameters of its animation graph, before
 * the graph plays: the movement as the last frame left it, which the clips then follow (the
 * movement of this frame takes the root motion they play).
 *
 * A clip played over the graph (playClipOver) ends here: at anything asked of the character, or
 * once it has played out.
 *
 * It also steers the turn on the spot: it keeps each turn's angle, tells the graph when the way to
 * face got away from the turn under way, and warps the clips' turn
 * (CharacterMovementComponent.rootTurnScale) so that the turn ends facing the way asked, whatever
 * angle its clips were animated for.
 */
export class LocomotionAnimSystem extends System {
  constructor() {
    super('LocomotionAnimSystem', SystemPriorities.LOCOMOTION_ANIM, 'render');
  }

  update(deltaTime: number): void {
    for (const entity of this.world.getEntitiesWithComponents([
      CharacterMovementComponent,
      MoveIntentComponent,
      LocomotionAnimComponent,
      AnimGraphComponent,
    ])) {
      const anim = entity.getComponent<AnimGraphComponent>(AnimGraphComponent.componentName);
      const { graph } = anim;
      if (!graph) continue;
      const locomotion = entity.getComponent<LocomotionAnimComponent>(
        LocomotionAnimComponent.componentName,
      );
      const { params } = locomotion;
      const movement = entity.getComponent<CharacterMovementComponent>(
        CharacterMovementComponent.componentName,
      );
      const intent = entity.getComponent<MoveIntentComponent>(MoveIntentComponent.componentName);
      // The graph takes what cut the clip short this same frame
      if (anim.over && (intent.asksAnything() || playedOut(anim))) endClipOver(entity);
      const [dx, dz] = intent.direction;
      const moving = dx !== 0 || dz !== 0;
      const strafe = strafeAngle(intent);
      if (params.speed) graph.set(params.speed, movement.speed);
      const [vx, vz] = movement.velocity;
      if (params.pace) graph.set(params.pace, Math.hypot(vx, vz));
      if (params.slowing) {
        // Over the asked gait's speed, the code brakes the character down to it
        const cap = movement.tuning.gaitSpeeds[intent.gait] * intent.speedScale;
        graph.set(params.slowing, moving && vx * vx + vz * vz > OVER_CAP * cap * cap);
      }
      if (params.moving) graph.set(params.moving, moving);
      const lean = movement.tuning.lean;
      if (params.lean && lean) {
        // Into the turn the facing makes on the ground, upright again once it stops turning
        const turning = moving && !movement.airborne ? movement.yawRate * lean.scale : 0;
        const target = Math.max(-1, Math.min(1, turning));
        const rate = lean.rate[intent.gait];
        locomotion.lean += (target - locomotion.lean) * Physics.approach(deltaTime, 1 / rate);
        graph.set(params.lean, locomotion.lean);
      }
      if (params.turn) {
        graph.set(
          params.turn,
          moving && strafe === undefined ? wrapAngle(Math.atan2(dx, dz) - movement.yaw) : 0,
        );
      }
      const strafes = strafe !== undefined && movement.tuning.strafeSpeed !== undefined;
      if (params.strafing) graph.set(params.strafing, strafes);
      if (params.backing) graph.set(params.backing, strafes && Math.abs(strafe) > BACKING);
      if (params.side && params.back) {
        const pace = movement.tuning.strafeSpeed;
        const [sin, cos] = [Math.sin(movement.yaw), Math.cos(movement.yaw)];
        const side = pace ? clamp((vx * cos - vz * sin) / pace, -1, 1) : 0;
        const rest = 1 - Math.abs(side);
        graph.set(params.side, side);
        graph.set(
          params.back,
          pace && rest > 0 ? clamp(-(vx * sin + vz * cos) / pace / rest, 0, 1) : 0,
        );
      }
      if (params.gait) graph.set(params.gait, GAIT_MARK[intent.gait]);
      if (params.jumping) graph.set(params.jumping, movement.jumping);
      if (params.falling) {
        const dropped = -movement.height > FALL_JUMPS * movement.tuning.jumpHeight;
        graph.set(params.falling, movement.airborne && !movement.jumping && dropped);
      }
      if (params.high) {
        graph.set(params.high, movement.height > HIGH_JUMPS * movement.tuning.jumpHeight);
      }
      if (
        params.attack ||
        params.skill ||
        params.ultimate ||
        params.comboSkill ||
        params.dodge ||
        params.steer
      ) {
        asks(params, locomotion, movement, intent, graph);
      }
      if (params.turnInPlace) {
        const curves = entity.tryGetComponent(AnimCurvesComponent)?.values;
        turnInPlace(params.turnInPlace, locomotion, movement, intent, curves, graph, deltaTime);
      }
    }
  }
}

// Whether the clip played over the graph, one that does not loop, is at its end
function playedOut({ pick, current }: AnimGraphComponent): boolean {
  if (!current || pick?.loop) return false;
  return current.elapsed * current.speed >= current.clip.duration;
}

// An ask holds until the graph moves to another state: the state it asked for, entered, or one
// it cannot be taken from (the ask is dropped). An action's later parts are its first state's. The graph buffers no input itself: a trigger
// lasts one frame.
function asks(
  params: LocomotionAnimComponent['params'],
  state: LocomotionAnimComponent,
  movement: CharacterMovementComponent,
  intent: MoveIntentComponent,
  graph: AnimGraphInstance,
): void {
  const current = (graph.state && state.continues[graph.state]) || graph.state;
  if (current !== state.graphState) {
    state.graphState = current;
    // A dodge asked on the ground is taken at once (it cuts whatever plays there short, a
    // dodge once that stops blocking): the state the graph moved on to is the dodge, which
    // goes along the facing, so the facing turns to the way asked
    movement.travelYaw = undefined;
    if (state.dodgeAsked && state.dodgeYaw !== undefined) {
      movement.yaw = facingYaw(state.dodgeYaw, aimYawOf(intent));
      if (movement.yaw !== state.dodgeYaw) movement.travelYaw = state.dodgeYaw;
    }
    state.attackAsked = false;
    state.skillAsked = false;
    state.ultimateAsked = false;
    state.comboSkillAsked = false;
    state.dodgeAsked = false;
    state.dodgeYaw = undefined;
    state.steered = false;
  }
  state.steered ||= intent.steer;
  state.attackAsked ||= intent.attack;
  state.skillAsked ||= intent.skill;
  state.ultimateAsked ||= intent.ultimate;
  state.comboSkillAsked ||= intent.comboSkill;
  if (intent.dodge) {
    const [dx, dz] = intent.direction;
    state.dodgeAsked = true;
    state.dodgeYaw = !movement.jumping && (dx !== 0 || dz !== 0) ? Math.atan2(dx, dz) : undefined;
  }
  intent.attack = false;
  intent.skill = false;
  intent.ultimate = false;
  intent.comboSkill = false;
  intent.dodge = false;
  intent.steer = false;
  if (params.attack) graph.set(params.attack, state.attackAsked);
  if (params.skill) graph.set(params.skill, state.skillAsked);
  if (params.ultimate) graph.set(params.ultimate, state.ultimateAsked);
  if (params.comboSkill) graph.set(params.comboSkill, state.comboSkillAsked);
  if (params.dodge) graph.set(params.dodge, state.dodgeAsked);
  if (params.steer) graph.set(params.steer, state.steered);
}

function turnInPlace(
  params: TurnInPlaceParams,
  state: LocomotionAnimComponent,
  movement: CharacterMovementComponent,
  intent: MoveIntentComponent,
  curves: ReadonlyMap<number, number> | undefined,
  graph: AnimGraphInstance,
  deltaTime: number,
): void {
  const [fx, fz] = intent.face;
  const faceYaw = fx !== 0 || fz !== 0 ? Math.atan2(fx, fz) : undefined;
  const angle = faceYaw === undefined ? 0 : wrapAngle(faceYaw - movement.yaw);
  const swing =
    faceYaw === undefined || state.faceYaw === undefined || deltaTime <= 0
      ? 0
      : Math.abs(wrapAngle(faceYaw - state.faceYaw)) / deltaTime;
  state.faceYaw = faceYaw;
  graph.set(params.face, angle);

  // A turn's clips raise their new-turn curve as it is entered: that turn plays in the state
  // other than the last one's
  const window = curves?.get(NEW_TURN) ?? 0;
  if (window > 0 && state.turnWindow <= 0) state.turnOnA = !state.turnOnA;
  state.turnWindow = window;
  graph.set(params.onA, state.turnOnA);

  const played = curves?.get(TURN_PLAYED);
  if (played !== undefined && (played < 0.01 || played > 0.99)) state.turnAngle = 0;
  // The turn under way takes the angle while its window is open; outside it, the angle waits
  // in the state the next turn enters
  const current = state.turnOnA ? params.angleA : params.angleB;
  const next = state.turnOnA ? params.angleB : params.angleA;
  if (window > 0) {
    state.turnAngle = Math.abs(angle);
    graph.set(current, angle);
  } else {
    graph.set(next, angle);
  }

  let again = false;
  let warp = 1;
  if (played !== undefined) {
    const remaining = Math.abs(angle);
    // What the turn has left to turn, by the angle it set out on
    const left = Math.abs(1 - played) * state.turnAngle;
    again = left * AGAIN_RATIO < remaining && remaining > MIN_AGAIN;
    if (swing <= SWINGING && left > 0) warp = Math.min(remaining / left, MAX_WARP);
  }
  graph.set(params.again, again);
  movement.rootTurnScale = warp;
}
