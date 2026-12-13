import type { MovementTuning } from '@ecs/components/movement/CharacterMovementComponent';
import type { HGRPBattle } from '../formats/battle';
import { type HGRPMovementSetting, type HGRPMovementSettings } from '../formats/gameplaySettings';
import { unityCurve } from '../formats/curve';

// How a character moves in control mode, resolved from the data's movement settings and the
// character's own multipliers (workbook 2026-12-05-movement-real-data). The setting's metres are
// the model's units: the HGRP models are at metre scale.

// The setting every character moves under
const DEFAULT_SETTING = 'Default';
const DEGREES = Math.PI / 180;

export interface HGRPMovementRole {
  // A squad follower, not the character the player moves: the squad's accelerations, and no
  // rotation easing by how long the ask has lasted (that measure is the main character's)
  follower: boolean;
}

// The collision proxy most characters' battle data carry (metres): the body of one without data
const DEFAULT_BODY = { radius: 0.35, height: 1.66 };

/**
 * The character's body in the collision world, an upright capsule on its feet, in model units
 * (metres): its battle data's collision proxy (CharacterMovementComponentData.proxyShape).
 */
export function hgrpBody(battle: HGRPBattle | undefined): { radius: number; height: number } {
  return battle?.movement?.body ?? DEFAULT_BODY;
}

/**
 * The movement of a character with `battle`'s per-character data (its gait speed multipliers)
 * under the Default MovementSetting. Without battle data the multipliers are 1.
 */
export function hgrpMovementTuning(
  settings: HGRPMovementSettings,
  battle: HGRPBattle | undefined,
  { follower }: HGRPMovementRole,
): MovementTuning {
  const setting = settings.settings[DEFAULT_SETTING];
  if (!setting) throw new Error(`[hgrp] movement.json has no ${DEFAULT_SETTING} setting`);
  const multipliers = battle?.movement?.speedMultipliers ?? { walk: 1, run: 1, sprint: 1 };
  type Field = keyof HGRPMovementSetting;
  const per = (walk: Field, run: Field, sprint: Field) => {
    const value = (name: Field) => {
      const found = setting[name];
      if (typeof found !== 'number') throw new Error(`[hgrp] MovementSetting has no ${name}`);
      return found;
    };
    return { walk: value(walk), run: value(run), sprint: value(sprint) };
  };
  const speeds = per('_walkSpeed', '_runSpeed', '_sprintSpeed');

  return {
    // A gait's speed: the setting's speed × movementData's multiplier
    gaitSpeeds: {
      walk: speeds.walk * multipliers.walk,
      run: speeds.run * multipliers.run,
      sprint: speeds.sprint * multipliers.sprint,
    },
    // Acceleration: the main character's, or a squad member's
    acceleration: follower
      ? per('_squadWalkAcceleration', '_squadRunAcceleration', '_squadSprintAcceleration')
      : per('_walkAcceleration', '_runAcceleration', '_sprintAcceleration'),
    // Friction per gait (the setting's plain `_friction` field is unused)
    friction: per('_walkFriction', '_runFriction', '_sprintFriction'),
    // Braking without an ask: `_maxDeceleration` and `_noInputFriction`
    brakingDeceleration: setting._maxDeceleration,
    brakingFriction: setting._noInputFriction,
    // The facing's smooth time; the rotation speeds only scale it by their ratio to the final rate,
    // which is 1 without ability or environment multipliers
    rotationSmoothTime: per(
      '_rotationSmoothTimeWalk',
      '_rotationSmoothTimeRun',
      '_rotationSmoothTimeSprint',
    ),
    rotationSmoothByMoveTime: follower
      ? undefined
      : unityCurve(
          setting._rotationSmoothMultiplierByMoveTime,
          '_rotationSmoothMultiplierByMoveTime',
        ),
    lean: {
      scale: setting._leanAmountScale,
      rate: per(
        '_leanAmountSmoothWalkSpeed',
        '_leanAmountSmoothRunSpeed',
        '_leanAmountSmoothSprintSpeed',
      ),
    },
    jumpHeight: setting._maxJumpHeight,
    gravity: setting._gravity,
    fallingGravity: setting._fallingGravity,
    apexTime: setting._apexTime,
    apexGravity: setting._apexGravity,
    maxFallingSpeed: setting._maxFallingSpeed,
    jumpDelay: setting._jumpDelay,
    jumpBufferTime: setting._jumpBufferTime,
    takeoffSpeed: per(
      '_startHorizontalSpeedWalk',
      '_startHorizontalSpeedRun',
      '_startHorizontalSpeedSprint',
    ),
    maxTakeoffSpeed: setting._inAirMaxInitHorizontalSpeed,
    airMaxSpeed: per(
      '_inAirMaxHorizontalSpeedWalk',
      '_inAirMaxHorizontalSpeedRun',
      '_inAirMaxHorizontalSpeedSprint',
    ),
    airAcceleration: setting._inAirAcceleration,
    airDeceleration: per(
      '_inAirDecelerationNoInputWalk',
      '_inAirDecelerationNoInputRun',
      '_inAirDecelerationNoInputSprint',
    ),
    airSteeringDeceleration: per(
      '_inAirDecelerationWithInputWalk',
      '_inAirDecelerationWithInputRun',
      '_inAirDecelerationWithInputSprint',
    ),
    airTurn: {
      initial: setting._inAirInitialAngularSpeed * DEGREES,
      acceleration: setting._inAirAngularAcceleration * DEGREES,
      deceleration: setting._inAirAngularDeceleration * DEGREES,
      max: setting._inAirMaxAngularSpeed * DEGREES,
    },
  };
}
