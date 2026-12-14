import { describe, expect, it } from 'vitest';
import type { HGRPBattle } from '../../formats/battle';
import type { HGRPMovementSetting, HGRPMovementSettings } from '../../formats/gameplaySettings';
import { hgrpMovementTuning } from '../movement';

// The fields of MovementSetting_Default the resolution reads (the export, _global/movement.json)
const DEFAULT = {
  m_Name: 'MovementSetting_Default',
  _walkSpeed: 1.5,
  _runSpeed: 5,
  _sprintSpeed: 7,
  _walkAcceleration: 9,
  _runAcceleration: 40,
  _sprintAcceleration: 60,
  _squadWalkAcceleration: 9,
  _squadRunAcceleration: 9999,
  _squadSprintAcceleration: 9999,
  _maxDeceleration: 10,
  _walkFriction: 0.2,
  _runFriction: 0.9,
  _sprintFriction: 1.1,
  _noInputFriction: 0.4,
  _rotationSmoothTimeWalk: 0.2,
  _rotationSmoothTimeRun: 0.142,
  _rotationSmoothTimeSprint: 0.135,
  _rotationSmoothMultiplierByMoveTime: {
    m_Curve: [
      { time: 0, value: 0.5, inSlope: 4.770387, outSlope: 4.770387, weightedMode: 0 },
      { time: 0.2, value: 1, inSlope: 0, outSlope: 0, weightedMode: 0 },
    ],
    m_PreInfinity: 2,
    m_PostInfinity: 2,
  },
  _maxJumpHeight: 2.1,
  _gravity: 40,
  _fallingGravity: 38,
  _maxFallingSpeed: 80,
  _apexTime: 0.1,
  _apexGravity: 0,
  _jumpDelay: 0,
  _jumpBufferTime: 0.0667,
  _startHorizontalSpeedWalk: 2.1,
  _startHorizontalSpeedRun: 6,
  _startHorizontalSpeedSprint: 9,
  _inAirMaxInitHorizontalSpeed: 12.5,
  _inAirMaxHorizontalSpeedWalk: 1.8,
  _inAirMaxHorizontalSpeedRun: 4.75,
  _inAirMaxHorizontalSpeedSprint: 6.5,
  _inAirAcceleration: 60,
  _inAirDecelerationNoInputWalk: 10,
  _inAirDecelerationNoInputRun: 10,
  _inAirDecelerationNoInputSprint: 10,
  _inAirDecelerationWithInputWalk: 5,
  _inAirDecelerationWithInputRun: 5,
  _inAirDecelerationWithInputSprint: 5,
  _inAirAngularAcceleration: 100,
  _inAirAngularDeceleration: 300,
  _inAirMaxAngularSpeed: 250,
  _inAirInitialAngularSpeed: 400,
  _leanAmountScale: 1.42,
  _leanAmountSmoothWalkSpeed: 3,
  _leanAmountSmoothRunSpeed: 3.25,
  _leanAmountSmoothSprintSpeed: 3.5,
} satisfies HGRPMovementSetting;

const SETTINGS: HGRPMovementSettings = { settings: { Default: DEFAULT } };

// purrche's CharacterMovementComponentData.movementData multipliers
const PURRCHE = {
  movement: { speedMultipliers: { walk: 0.88, run: 0.88, sprint: 0.88 }, body: null },
} as unknown as HGRPBattle;

describe('hgrpMovementTuning', () => {
  it('takes the Default setting’s gait speeds times the character’s multipliers', () => {
    const tuning = hgrpMovementTuning(SETTINGS, PURRCHE, { follower: false });
    expect(tuning.gaitSpeeds.walk).toBeCloseTo(1.32, 10);
    expect(tuning.gaitSpeeds.run).toBeCloseTo(4.4, 10);
    expect(tuning.gaitSpeeds.sprint).toBeCloseTo(6.16, 10);
    expect(hgrpMovementTuning(SETTINGS, undefined, { follower: false }).gaitSpeeds).toEqual({
      walk: 1.5,
      run: 5,
      sprint: 7,
    });
  });

  it('gives the player the main character’s accelerations and a follower the squad’s', () => {
    const player = hgrpMovementTuning(SETTINGS, undefined, { follower: false });
    const follower = hgrpMovementTuning(SETTINGS, undefined, { follower: true });
    expect(player.acceleration).toEqual({ walk: 9, run: 40, sprint: 60 });
    expect(follower.acceleration).toEqual({ walk: 9, run: 9999, sprint: 9999 });
    // The smooth time eases in with how long the player has asked; a follower has no such ask
    expect(player.rotationSmoothByMoveTime?.(0)).toBe(0.5);
    expect(player.rotationSmoothByMoveTime?.(1)).toBe(1);
    expect(follower.rotationSmoothByMoveTime).toBeUndefined();
  });

  it('carries the jump and air values, the air turn in radians', () => {
    const tuning = hgrpMovementTuning(SETTINGS, undefined, { follower: false });
    expect(tuning.jumpHeight).toBe(2.1);
    expect(Math.sqrt(2 * tuning.gravity * tuning.jumpHeight)).toBeCloseTo(12.961, 3);
    expect(tuning.takeoffSpeed).toEqual({ walk: 2.1, run: 6, sprint: 9 });
    expect(tuning.lean).toEqual({ scale: 1.42, rate: { walk: 3, run: 3.25, sprint: 3.5 } });
    expect(tuning.airTurn.max).toBeCloseTo((250 * Math.PI) / 180, 10);
  });

  it('refuses a setting that lacks a field it reads', () => {
    const { _runFriction: _, ...partial } = DEFAULT;
    const broken = { settings: { Default: partial as unknown as HGRPMovementSetting } };
    expect(() => hgrpMovementTuning(broken, undefined, { follower: false })).toThrow(
      /_runFriction/,
    );
  });
});
