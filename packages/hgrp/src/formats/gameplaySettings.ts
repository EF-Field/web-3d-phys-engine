import type { UnityAnimationCurve } from './curve';

// `_global/{movement,formation,aiFollow,aiGlobal}.json` (hgrp-cook battle): the data's
// gameplay ScriptableObjects, copied verbatim from the export. The types name the fields the viewer
// reads, in the export's own names; the rest of each asset is there but untyped.

// MovementSetting: the fields of the ground and air movement the viewer plays. Speeds m/s,
// accelerations m/s², times s, angles degrees.
export interface HGRPMovementSetting {
  m_Name: string;
  _walkSpeed: number;
  _runSpeed: number;
  _sprintSpeed: number;
  _walkAcceleration: number;
  _runAcceleration: number;
  _sprintAcceleration: number;
  _squadWalkAcceleration: number;
  _squadRunAcceleration: number;
  _squadSprintAcceleration: number;
  _maxDeceleration: number;
  _walkFriction: number;
  _runFriction: number;
  _sprintFriction: number;
  _noInputFriction: number;
  _rotationSmoothTimeWalk: number;
  _rotationSmoothTimeRun: number;
  _rotationSmoothTimeSprint: number;
  _rotationSmoothMultiplierByMoveTime: UnityAnimationCurve;
  _leanAmountScale: number;
  _leanAmountSmoothWalkSpeed: number;
  _leanAmountSmoothRunSpeed: number;
  _leanAmountSmoothSprintSpeed: number;
  _maxJumpHeight: number;
  _gravity: number;
  _fallingGravity: number;
  _maxFallingSpeed: number;
  _apexTime: number;
  _apexGravity: number;
  _jumpDelay: number;
  _jumpBufferTime: number;
  _startHorizontalSpeedWalk: number;
  _startHorizontalSpeedRun: number;
  _startHorizontalSpeedSprint: number;
  _inAirMaxInitHorizontalSpeed: number;
  _inAirMaxHorizontalSpeedWalk: number;
  _inAirMaxHorizontalSpeedRun: number;
  _inAirMaxHorizontalSpeedSprint: number;
  _inAirAcceleration: number;
  _inAirDecelerationNoInputWalk: number;
  _inAirDecelerationNoInputRun: number;
  _inAirDecelerationNoInputSprint: number;
  _inAirDecelerationWithInputWalk: number;
  _inAirDecelerationWithInputRun: number;
  _inAirDecelerationWithInputSprint: number;
  _inAirAngularAcceleration: number;
  _inAirAngularDeceleration: number;
  _inAirMaxAngularSpeed: number;
  _inAirInitialAngularSpeed: number;
}

export interface HGRPMovementSettings {
  // MovementSetting name -> the setting; every character starts on `Default` (selection.settings)
  settings: Record<string, HGRPMovementSetting>;
}

export interface HGRPFormationSlot {
  // Degrees about up from the leader's forward, Unity's sense (toward +X, its right)
  angle: number;
  radius: number;
}

// FormationSetting
export interface HGRPFormationSetting {
  // By squad size: scheme i places i + 1 followers (the scheme index is clamp(activeSlots − 2, 0,
  // count − 1), the leader holding slot 0)
  slotSchemes: { slots: HGRPFormationSlot[] }[];
  slotRefreshInterval: number;
  inPosTolerance: number;
  loosePosTolerance: number;
  teleportDis: number;
  changeGaitDis: number;
  predictedTime: number;
  speedRecordTime: number;
}

export interface HGRPFollowSpeedRange {
  minDistance: number;
  maxDistance: number;
  speedCurve: UnityAnimationCurve;
}

// AIFollowSetting: per entity template id, else `common`
export interface HGRPAIFollowSetting {
  followSetting: {
    _keyData: string[];
    _valueData: {
      walkSpeedSetting: HGRPFollowSpeedRange;
      runSpeedSetting: HGRPFollowSpeedRange;
      sprintSpeedSetting: HGRPFollowSpeedRange;
    }[];
  };
}

// AIGlobalSetting
export interface HGRPAIGlobalSetting {
  gaitChangeCD: number;
}

export interface HGRPGameplaySettings {
  movement: HGRPMovementSettings;
  formation: HGRPFormationSetting;
  aiFollow: HGRPAIFollowSetting;
  aiGlobal: HGRPAIGlobalSetting;
}

export type HGRPGameplaySettingName = keyof HGRPGameplaySettings;

export const HGRP_GAMEPLAY_SETTING_NAMES: readonly HGRPGameplaySettingName[] = [
  'movement',
  'formation',
  'aiFollow',
  'aiGlobal',
];
