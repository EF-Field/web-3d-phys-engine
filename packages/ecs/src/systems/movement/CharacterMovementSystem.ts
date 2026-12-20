import { Physics } from '@physics';
import { SkillCastComponent } from '../../components/combat/SkillCastComponent';
import {
  CharacterMovementComponent,
  type MovementTuning,
} from '../../components/movement/CharacterMovementComponent';
import { MoveIntentComponent } from '../../components/movement/MoveIntentComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { AnimCurvesComponent } from '../../components/rendering/AnimCurvesComponent';
import { RootMotionComponent } from '../../components/rendering/RootMotionComponent';
import { SkillCameraComponent } from '../../components/rendering/camera/SkillCameraComponent';
import { CollisionWorldSystem } from '../physics/CollisionWorldSystem';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import type { Vec3 } from '../../types/types';
import { skillDiveOf, skillMoveOf } from '../combat/skillMove';
import { wrapAngle } from './angles';
import { aimYawOf, facingYaw, strafeAngle, withinNeck } from './facing';
import {
  airTurn,
  airVelocity,
  carry,
  fall,
  groundVelocity,
  smoothDampAngle,
  takeoffVelocity,
} from './motion';
import { animatorHash } from '@animation/clip/parameters';
import { mat4, quat, vec3 } from 'gl-matrix';

const ROOT_MOTION_WEIGHT = animatorHash('RootMotionWeight');
const ROOT_MOTION_ROTATION_WEIGHT = animatorHash('RootMotionRotationWeight');
// Within 3° of the target, a step under 0.01° ends the turn on the target, so an eased turn settles
// instead of approaching forever
const ROTATION_SNAP = (3 * Math.PI) / 180;
const SETTLED_STEP = (0.01 * Math.PI) / 180;
// Time constant, seconds, of a cast's turn to its aim: done before a strike lands
const AIM_TIME = 0.04;

/**
 * Moves characters over the ground from their intent (MoveIntentComponent) and the root motion
 * their clips just played (RootMotionComponent), mixed the way the clips ask: the clips'
 * `RootMotionWeight` curve blends the travel from the code's (0) to the clips' (1), and the
 * facing is the clips' wherever they turn under a `RootMotionWeight` or
 * `RootMotionRotationWeight` above 0, the code's otherwise. A locomotion cycle is in place and
 * leaves it all to the code; a stop or a turn on the spot carries the character itself.
 *
 * The code's part is the movement model in ./motion: on the ground the velocity accelerates toward
 * the asked direction up to the gait's speed and brakes without an ask, and the facing eases toward
 * the asked direction on its own; the character travels along its velocity, so a sharp turn swings
 * wide rather than pivoting on the spot. A jump leaves with its takeoff velocity, is steered in the
 * air and falls under the tuning's gravities, whatever the clips play.
 *
 * Within a skill's move window (skillMoveOf) the player's direction carries the character at
 * the window's speed instead of the gait's, mixed with the clips' travel by their weight as on
 * any other frame, turning it toward the way it moves at the window's rate when the window
 * faces the move.
 *
 * The collision world (CollisionWorldSystem) carries the move when the character has a body in
 * it (a capsule ColliderComponent, enabled): the body slides along walls, climbs steps and keeps
 * to the ground, the ground point follows the surface under it, a walk off an edge falls, and a
 * flight lands where the body meets the ground. Without a body the character moves over the
 * level plane through its ground point and lands back on it.
 *
 * A render system, right after the animation: the motion the clips played this frame moves
 * the character on the frame it is drawn in, and a camera following it sees it move every
 * presented frame rather than at the logic tick's steps.
 */
export class CharacterMovementSystem extends System {
  private readonly rotation = quat.create();
  private readonly offset = vec3.create();
  private readonly rooted = vec3.create();
  private readonly desired: Vec3 = [0, 0, 0];

  constructor() {
    super('CharacterMovementSystem', SystemPriorities.CHARACTER_MOVEMENT, 'render');
  }

  update(deltaTime: number): void {
    const collision = this.world.getSystem<CollisionWorldSystem>(
      CollisionWorldSystem.systemName,
      this.priority,
    );
    for (const entity of this.world.getEntitiesWithComponents([
      CharacterMovementComponent,
      MoveIntentComponent,
      Transform3DComponent,
    ])) {
      const movement = entity.getComponent<CharacterMovementComponent>(
        CharacterMovementComponent.componentName,
      );
      const intent = entity.getComponent<MoveIntentComponent>(MoveIntentComponent.componentName);
      const transform = entity.getComponent<Transform3DComponent>(
        Transform3DComponent.componentName,
      );
      const scale = transform.scale[0];
      if (!movement.ground) {
        const ground = vec3.transformMat4(
          vec3.create(),
          movement.pivot,
          transform.getWorldMatrix(mat4.create()),
        );
        movement.ground = [ground[0], ground[1], ground[2]];
        movement.yaw = transform.rotation[1];
      }
      const tuning = movement.tuning;
      const [dx, dz] = intent.direction;
      // The way the body turns to as it moves
      const facing = facingYaw(Math.atan2(dx, dz), aimYawOf(intent));
      const share = Math.min(Math.hypot(dx, dz), 1);
      const length = Math.hypot(dx, dz);
      const asked: [number, number] = share > 0 ? [dx / length, dz / length] : [0, 0];
      // A skill that dives takes the flight from gravity: its clips carry the character while
      // they move it, else it drops straight
      const dive = movement.airborne ? skillDiveOf(entity) : undefined;
      const carried =
        dive && (dive.descends || entity.tryGetComponent(SkillCastComponent)!.elapsed < dive.start);
      const curves = entity.tryGetComponent(AnimCurvesComponent)?.values;
      const rootWeight = Math.min(Math.max(curves?.get(ROOT_MOTION_WEIGHT) ?? 0, 0), 1);
      const rotationWeight = curves?.get(ROOT_MOTION_ROTATION_WEIGHT) ?? 0;
      const motion = entity.tryGetComponent(RootMotionComponent);
      // A body in the collision world decides the landing; without one the level plane does
      const bodied = collision?.hasBody(entity) ?? false;
      const heightBefore = movement.height;

      // The clips' travel: where their motion carries the pivot, in the world
      const yaw = movement.yaw;
      vec3.set(this.rooted, 0, 0, 0);
      let rootTurn = 0;
      if (motion) {
        rootTurn = yawOf(motion.rotation) * movement.rootTurnScale;
        vec3.transformQuat(this.rooted, movement.pivot, motion.rotation);
        vec3.subtract(this.rooted, this.rooted, movement.pivot);
        vec3.add(this.rooted, this.rooted, motion.translation);
        quat.fromEuler(this.rotation, 0, (yaw * 180) / Math.PI, 0);
        vec3.transformQuat(this.rooted, this.rooted, this.rotation);
        if (movement.travelYaw !== undefined) {
          const along = Math.hypot(this.rooted[0], this.rooted[2]);
          this.rooted[0] = along * Math.sin(movement.travelYaw);
          this.rooted[2] = along * Math.cos(movement.travelYaw);
        }
        vec3.scale(this.rooted, this.rooted, scale);
      }

      // From the asked jump on the character is the air's: held through the jump's delay,
      // then flying for the part of the frame past it
      const flight = this.jump(
        movement,
        intent,
        asked,
        deltaTime,
        bodied ? -Infinity : 0,
        dive && {
          step: carried && rootWeight > 0 ? (rootWeight * this.rooted[1]) / scale : undefined,
          speed: dive.speed ?? tuning.maxFallingSpeed,
        },
      );
      intent.jump = false;
      const flying = flight !== undefined;
      // A fall the character did not jump into is gravity's alone: whatever it does (a cast, a
      // run) goes on moving it over the ground as before the ground went away
      const jumped = flying && movement.jumping;
      const skillMove = jumped ? undefined : skillMoveOf(entity);
      const weight = jumped && !dive ? 0 : rootWeight;

      movement.moveTime = share > 0 ? Math.max(movement.moveTime, 0) + deltaTime : 0;
      const v = movement.velocity;
      if (flying && dive) {
        v[0] = 0;
        v[1] = 0;
      } else if (jumped) {
        airVelocity(v, [asked[0] * share, asked[1] * share], intent.gait, tuning, flight);
        const toward: [number, number] = share > 0 ? [Math.sin(facing), Math.cos(facing)] : [0, 0];
        movement.yaw = airTurn(yaw, toward, movement, tuning, flight);
      } else if (skillMove) {
        const speed = skillMove.window.speed(skillMove.share);
        v[0] = asked[0] * share * speed;
        v[1] = asked[1] * share * speed;
        const { faceMove, turnSpeed } = skillMove.window;
        if (!faceMove || share <= 0) {
          movement.yawRate = 0;
        } else if (turnSpeed === undefined) {
          movement.yaw = this.turnToward(movement, facing, intent.gait, deltaTime);
        } else {
          movement.yawRate = 0;
          const turn = wrapAngle(facing - yaw);
          const step = turnSpeed * deltaTime;
          movement.yaw = wrapAngle(yaw + Math.max(-step, Math.min(step, turn)));
        }
      } else {
        const turning = rotationWeight > 0 || (weight > 0 && rootTurn !== 0);
        if (turning) {
          movement.yaw = wrapAngle(yaw + rootTurn);
          movement.yawRate = 0;
        } else if (share > 0) {
          movement.yaw = this.turnToward(movement, facing, intent.gait, deltaTime);
        } else {
          movement.yawRate = 0;
        }
        const cap =
          Math.min(tuning.gaitSpeeds[intent.gait], strafeCap(tuning, strafeAngle(intent))) *
          intent.speedScale;
        groundVelocity(v, asked, intent.gait, cap, tuning, deltaTime);
      }

      this.keepToAim(entity, movement, aimYawOf(intent), deltaTime);

      const travel = scale * (flight ?? deltaTime);
      const ground = movement.ground;
      const desired = this.desired;
      desired[0] = (1 - weight) * v[0] * travel + weight * this.rooted[0];
      desired[1] = movement.airborne ? (movement.height - heightBefore) * scale : 0;
      desired[2] = (1 - weight) * v[1] * travel + weight * this.rooted[2];
      const made = bodied
        ? this.collide(collision!, entity, movement, heightBefore, scale)
        : undefined;
      if (made === undefined) {
        ground[0] += desired[0];
        ground[2] += desired[2];
      }
      // The clips' pace along the facing (+Z of the character's own frame)
      const rootSpeed = motion && deltaTime > 0 ? motion.translation[2] / deltaTime : 0;
      // What the character actually covers: held against a wall it stands, whatever is asked
      movement.speed = ((1 - weight) * Math.hypot(v[0], v[1]) + weight * rootSpeed) * (made ?? 1);

      // The transform that keeps the pivot on the ground point at this facing
      quat.fromEuler(this.rotation, 0, (movement.yaw * 180) / Math.PI, 0);
      vec3.scale(this.offset, movement.pivot, scale);
      vec3.transformQuat(this.offset, this.offset, this.rotation);
      transform.setRotation([0, movement.yaw, 0]);
      transform.setPosition([
        ground[0] - this.offset[0],
        ground[1] + movement.height * scale - this.offset[1],
        ground[2] - this.offset[2],
      ]);
    }
  }

  /**
   * Moves the character's body by `this.desired` through the collision world, from where it
   * stands (the ground point, lifted by the flight's height): on the ground the ground point
   * follows the surface, or starts a fall when there is none under it; in the air the height is
   * the body's above the point it left from, and the flight lands where the body meets the
   * ground on the way down. Returns the share of the asked ground travel the body made (less
   * than 1 against a wall), undefined when the world did not take the move.
   */
  private collide(
    collision: CollisionWorldSystem,
    entity: Entity,
    movement: CharacterMovementComponent,
    heightBefore: number,
    scale: number,
  ): number | undefined {
    const ground = movement.ground!;
    const from: Vec3 = [ground[0], ground[1] + heightBefore * scale, ground[2]];
    const desired = this.desired;
    const move = collision.moveCharacter(entity, from, desired, !movement.airborne);
    if (!move) return undefined;
    const [x, y, z] = move.feet;
    const asked = Math.hypot(desired[0], desired[2]);
    const made = asked > 0 ? Math.min(Math.hypot(x - ground[0], z - ground[2]) / asked, 1) : 1;
    ground[0] = x;
    ground[2] = z;
    if (!movement.airborne) {
      if (move.grounded || movement.jumping) {
        ground[1] = y;
        return made;
      }
      // Walked off an edge: a fall from here, not a jump — nothing the character does changes
      movement.airborne = true;
      movement.apexIn = 0;
      movement.verticalSpeed = 0;
      movement.height = (y - ground[1]) / scale;
      return made;
    }
    movement.height = (y - ground[1]) / scale;
    if (move.grounded && movement.verticalSpeed <= 0) {
      ground[1] = y;
      movement.height = 0;
      movement.verticalSpeed = 0;
      movement.apexIn = 0;
      movement.airborne = false;
      movement.jumping = false;
    }
    return made;
  }

  /**
   * Keeps the body where its head can turn to the aim, however fast the aim swings. A cast turns
   * to the aim as it begins, over its first moments, and is carried round with it from there, on
   * top of whatever its clips turn: a spin they make is played out. While a skill's camera has
   * the view, the aim is no one's eyes and leaves the body alone.
   */
  private keepToAim(
    entity: Entity,
    movement: CharacterMovementComponent,
    aim: number | undefined,
    deltaTime: number,
  ): void {
    const cast = entity.tryGetComponent(SkillCastComponent);
    const casting = cast?.acting !== undefined;
    const swung =
      aim === undefined || movement.aimYaw === undefined ? 0 : wrapAngle(aim - movement.aimYaw);
    movement.aimYaw = aim;
    // A clip played by hand has the body to itself, and turns the view instead (FollowCameraSystem)
    const watched =
      entity.tryGetComponent(SkillCameraComponent)?.playing !== undefined ||
      entity.tryGetComponent(AnimGraphComponent)?.over !== undefined;
    if (cast && cast.cast !== movement.aimedCast) {
      movement.aimedCast = cast.cast;
      movement.aimTurn = casting && aim !== undefined ? wrapAngle(aim - movement.yaw) : 0;
    } else if (casting && !watched) {
      movement.yaw = wrapAngle(movement.yaw + swung);
    }
    if (movement.aimTurn !== 0) {
      const left = movement.aimTurn * (1 - Physics.approach(deltaTime, AIM_TIME));
      const step = Math.abs(left) < SETTLED_STEP ? movement.aimTurn : movement.aimTurn - left;
      movement.yaw = wrapAngle(movement.yaw + step);
      movement.aimTurn -= step;
    }
    if (aim !== undefined && !casting && !watched) movement.yaw = withinNeck(movement.yaw, aim);
  }

  /**
   * Eases the facing toward `target` with a damped spring (SmoothDamp): the gait's smooth time,
   * shortened while the ask is young by the tuning's curve of how long it has lasted, and settled
   * once within ROTATION_SNAP of the target and barely moving.
   */
  private turnToward(
    movement: CharacterMovementComponent,
    target: number,
    gait: MoveIntentComponent['gait'],
    deltaTime: number,
  ): number {
    const { tuning } = movement;
    const byMoveTime = tuning.rotationSmoothByMoveTime;
    const smoothTime =
      tuning.rotationSmoothTime[gait] * (byMoveTime ? byMoveTime(movement.moveTime) : 1);
    const [yaw, rate] = smoothDampAngle(
      movement.yaw,
      target,
      movement.yawRate,
      smoothTime,
      deltaTime,
    );
    movement.yawRate = rate;
    if (
      Math.abs(wrapAngle(target - yaw)) < ROTATION_SNAP &&
      Math.abs(yaw - movement.yaw) < SETTLED_STEP
    ) {
      movement.yawRate = 0;
      return wrapAngle(target);
    }
    return wrapAngle(yaw);
  }

  /**
   * Plays the jump for `deltaTime` (takeoff, then flight): an asked jump, or one buffered before
   * landing, starts on the ground with the takeoff velocity, leaves it once its delay is over at
   * the speed that climbs the jump height, then flies until it is back down — or, under a skill
   * that dives (skillDiveOf), is carried by its clips or dropped straight. A fall off an edge
   * flies the same way without a jump. Returns the seconds of this frame it flew (0 through the
   * delay); undefined on the ground, the landing frame included.
   */
  private jump(
    movement: CharacterMovementComponent,
    intent: MoveIntentComponent,
    asked: readonly [number, number],
    deltaTime: number,
    floor: number,
    dive?: { step: number | undefined; speed: number },
  ): number | undefined {
    const { tuning } = movement;
    if (intent.jump) movement.jumpBuffered = tuning.jumpBufferTime;
    const wanted = intent.jump || movement.jumpBuffered > 0;
    movement.jumpBuffered = Math.max(movement.jumpBuffered - deltaTime, 0);
    if (wanted && !movement.jumping && !movement.airborne && tuning.jumpHeight > 0) {
      movement.jumping = true;
      movement.jumpBuffered = 0;
      movement.takeoffIn = tuning.jumpDelay;
      movement.airTurnSpeed = tuning.airTurn.initial;
      takeoffVelocity(movement.velocity, asked, intent.gait, tuning);
    }
    if (!movement.jumping && !movement.airborne) return undefined;
    let flight = deltaTime;
    if (!movement.airborne) {
      movement.takeoffIn -= deltaTime;
      if (movement.takeoffIn > 0) return 0;
      flight = -movement.takeoffIn;
      movement.airborne = true;
      movement.apexIn = 0;
      movement.verticalSpeed = Math.sqrt(2 * tuning.gravity * tuning.jumpHeight);
    }
    const down = dive
      ? carry(movement, dive.step, dive.speed, flight, floor)
      : fall(movement, tuning, flight, floor);
    if (down) {
      movement.airborne = false;
      movement.jumping = false;
      return undefined;
    }
    return flight;
  }
}

// How fast a body goes at `angle` off its facing without facing that way: its sideways and backward
// steps blended, each at the strafe speed, carry it slower between the two
function strafeCap(tuning: MovementTuning, angle: number | undefined): number {
  if (angle === undefined || tuning.strafeSpeed === undefined) return Infinity;
  return tuning.strafeSpeed / (Math.abs(Math.sin(angle)) + Math.abs(Math.cos(angle)));
}

// The turn of a rotation about the up axis, radians
function yawOf(q: quat): number {
  return Math.atan2(2 * (q[3] * q[1] + q[0] * q[2]), 1 - 2 * (q[1] * q[1] + q[0] * q[0]));
}

function approach(value: number, target: number, step: number): number {
  return value < target ? Math.min(value + step, target) : Math.max(value - step, target);
}
