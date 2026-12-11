// The cameras a controlled character's skills take over the view with (AnimatedCameraAction):
// the camera actions on the timelines of the skills its actions cast, with the tracks
// `HGRPBattle.cameras` names (hgrp-cook skill-cameras), become its SkillCameraComponent,
// which SkillCameraSystem plays while the follow camera follows it. A key the export names no
// clip for, or an inherit type the viewer cannot stand for, is left out and counted.
import type {
  SkillActorVisibilityAction,
  SkillCameraAction,
  SkillCameraImpulseAction,
  SkillCameraMount,
  SkillCameraPitchInherit,
  SkillCameraTrack,
  SkillCameraYawInherit,
  SkillCameraZoomInherit,
  SkillTimeScaleAction,
} from '@ecs/components/rendering/camera/SkillCameraComponent';
import type { HGRPBattle, HGRPSkill, HGRPSkillAction, HGRPTimelineAction } from '../formats/battle';
import type { HGRPAssetSet } from '../assets/assetSet';

export const HGRP_CAMERA_TRACK_SCHEMA_VERSION = 1;

/** `<actor>/cameras/<clip>.json` */
export interface HGRPCameraTrack {
  schemaVersion: typeof HGRP_CAMERA_TRACK_SCHEMA_VERSION;
  clip: string;
  sampleRate: number;
  frameCount: number;
  position: number[];
  rotation: number[];
  fov: number[] | null;
}

export interface HGRPSkillCameras {
  bySkill: Map<string, SkillCameraAction[]>;
  impulses: Map<string, SkillCameraImpulseAction[]>;
  timeScales: Map<string, SkillTimeScaleAction[]>;
  actorVisibilities: Map<string, SkillActorVisibilityAction[]>;
  mount: SkillCameraMount;
}

export interface HGRPSkillCameraDirectives {
  impulses: Map<string, SkillCameraImpulseAction[]>;
  timeScales: Map<string, SkillTimeScaleAction[]>;
  actorVisibilities: Map<string, SkillActorVisibilityAction[]>;
}

type CameraAction = Extract<HGRPSkillAction, { kind: 'camera' }>;

interface RawActionLike {
  kind?: string;
  $type?: string;
  type?: string;
  start?: number;
  end?: number;
  data?: Record<string, unknown>;
  [key: string]: unknown;
}

// An IfElse condition as the skill cameras' caster meets it: the character under control, in a
// scene with nothing for a camera's motion to run into. Undefined for one it cannot decide.
function cameraConditionHolds(condition: { type: string }): boolean | undefined {
  switch (condition.type) {
    case 'CheckMainCharacterCondition+Data':
    case 'CheckSkillCameraMotionFree+Data':
      return true;
    default:
      return undefined;
  }
}

// Walks a timeline action array through branches whose conditions are statically known.
function walkBranchActions(
  actions: readonly HGRPTimelineAction[],
  onLeaf: (action: HGRPTimelineAction) => void,
  onUndecidedBranch?: (undecidedType: string, branch: Extract<HGRPTimelineAction, { kind: 'branch' }>) => void,
): void {
  for (const action of actions) {
    if (action.kind !== 'branch') {
      onLeaf(action);
      continue;
    }
    const held = action.conditions.map(cameraConditionHolds);
    const undecided = action.conditions.find((_, i) => held[i] === undefined);
    if (undecided) {
      onUndecidedBranch?.(undecided.type, action);
      continue;
    }
    walkBranchActions(held.every(Boolean) ? action.then : action.else, onLeaf, onUndecidedBranch);
  }
}

// The camera actions a cast takes, through the sides of the branches it decides
function cameraActions(
  actions: readonly HGRPTimelineAction[],
  skip: (reason: string) => void,
): CameraAction[] {
  const out: CameraAction[] = [];
  walkBranchActions(
    actions,
    (action) => {
      if (action.kind === 'camera') out.push(action);
    },
    (undecidedType, branch) => {
      if (cameraActions([...branch.then, ...branch.else], () => {}).length > 0) {
        skip(`branch on ${undecidedType}`);
      }
    },
  );
  return out;
}

// AnimatedCameraAction.horizontalInheritType (AnimatedCameraController._FitLevelCameraParam)
function yawInherit(data: Record<string, unknown>): SkillCameraYawInherit | undefined {
  switch (data.horizontalInheritType) {
    case 0:
      return { kind: 'previous' };
    case 1:
      return { kind: 'animated' };
    case 2:
      return { kind: 'custom', degrees: Number(data.outRelativeHorizontalAngle ?? 0) };
    default:
      return undefined;
  }
}

function pitchInherit(data: Record<string, unknown>): SkillCameraPitchInherit {
  switch (data.verticalInheritType) {
    case 1:
      return { kind: 'animated' };
    case 2:
      return { kind: 'custom', value: Number(data.outVerticalValue ?? 0.5) };
    case 0:
    default:
      return { kind: 'previous' };
  }
}

function zoomInherit(data: Record<string, unknown>): SkillCameraZoomInherit {
  switch (data.zoomScaleInheritType) {
    case 1:
      return { kind: 'animated' };
    case 2:
      return { kind: 'custom', scale: Number(data.outZoomScale ?? 1) };
    case 0:
    default:
      return { kind: 'previous' };
  }
}

function vectorOffset(raw: unknown): readonly [number, number, number] {
  const obj = raw as { x?: unknown; y?: unknown; z?: unknown } | undefined;
  // Unity right/left X-mirror matches frames.ts convention
  return [-Number(obj?.x ?? 0), Number(obj?.y ?? 0), Number(obj?.z ?? 0)];
}

function parseImpulse(
  raw: RawActionLike,
  frameRate: number,
): SkillCameraImpulseAction | undefined {
  const data = (raw.data ?? raw) as Record<string, unknown>;
  const start = Number(raw.start ?? data.start ?? 0) / frameRate;
  const end = Number(raw.end ?? data.end ?? raw.start ?? 0) / frameRate;
  const envelope = data.timeEnvelope as { m_DecayTime?: unknown; m_SustainTime?: unknown } | undefined;
  const envelopeDuration =
    Number(envelope?.m_SustainTime ?? 0) + Number(envelope?.m_DecayTime ?? 0);
  const rawDuration = Number(data.duration ?? data.impulseDuration ?? 0);
  const duration =
    rawDuration > 0 ? rawDuration : envelopeDuration > 0 ? envelopeDuration : Math.max(0, end - start);
  const amplitude = Number(data.amplitude ?? data.amplitudeGain ?? 1);
  if (duration <= 0 || amplitude === 0) return undefined;
  return {
    start,
    duration,
    amplitude,
    frequency: Number(data.frequency ?? data.frequencyGain ?? 1),
    radius: Number(data.radius ?? data.impactRadius ?? data.dissipationDistance ?? 100),
    offset: vectorOffset(data.offset ?? raw.offset),
  };
}

function parseTimeScale(
  kind: SkillTimeScaleAction['kind'],
  raw: RawActionLike,
  frameRate: number,
): SkillTimeScaleAction | undefined {
  const data = (raw.data ?? raw) as Record<string, unknown>;
  const startFrame = Number(raw.start ?? data.start ?? 0);
  const endFrame = Number(raw.end ?? data.end ?? startFrame);
  const start = startFrame / frameRate;
  const rawDuration = Number(data.duration ?? 0);
  const duration = rawDuration > 0 ? rawDuration : Math.max(0, (endFrame - startFrame) / frameRate);
  if (duration <= 0) return undefined;

  const defaultScale = kind === 'hitStop' ? 0.05 : kind === 'ultimateTime' ? 0.1 : 1;
  const timeScale = Number(data.timeScale ?? data.dilationScale ?? data.scale ?? defaultScale);
  let scope: 'host' | 'world' = kind === 'hitStop' ? 'host' : 'world';
  if (data.onlySelf === true || data.affectSelfOnly === true || data.targetType === 'self') {
    scope = 'host';
  } else if (data.onlySelf === false || data.affectWorld === true || data.targetType === 'world') {
    scope = 'world';
  }
  const affectSelf =
    data.affectSelf !== undefined
      ? Boolean(data.affectSelf)
      : kind === 'ultimateTime'
        ? false
        : true;
  return { kind, start, end: start + duration, timeScale, scope, affectSelf };
}

function parseShowHideActor(
  raw: RawActionLike,
  frameRate: number,
): SkillActorVisibilityAction | undefined {
  const data = (raw.data ?? raw) as Record<string, unknown>;
  const startFrame = Number(raw.start ?? data.start ?? 0);
  const endFrame = Number(raw.end ?? data.end ?? startFrame);
  const start = startFrame / frameRate;
  const rawDuration = Number(data.duration ?? 0);
  const end = rawDuration > 0 ? start + rawDuration : endFrame / frameRate;
  if (end <= start) return undefined;
  const visible =
    data.isShow !== undefined
      ? Boolean(data.isShow)
      : data.show !== undefined
        ? Boolean(data.show)
        : data.visible !== undefined
          ? Boolean(data.visible)
          : data.hide !== undefined
            ? !data.hide
            : false;
  return { start, end, visible };
}

function classifyAction(raw: RawActionLike, hintKey = ''): string {
  if (typeof raw.kind === 'string') return raw.kind;
  const typeTag = String(raw.$type ?? raw.type ?? hintKey);
  if (typeTag.includes('CameraImpulseAction')) return 'cameraImpulse';
  if (typeTag.includes('HitStopAction')) return 'hitStop';
  if (typeTag.includes('TimeDilationAction')) return 'timeDilation';
  if (typeTag.includes('UltimateTimeAction')) return 'ultimateTime';
  if (typeTag.includes('ShowHideActor')) return 'showHideActor';
  return '';
}

function collectDirective(
  raw: RawActionLike,
  frameRate: number,
  hintKey: string,
  impulses: SkillCameraImpulseAction[],
  timeScales: SkillTimeScaleAction[],
  actorVisibilities: SkillActorVisibilityAction[],
): void {
  const kind = classifyAction(raw, hintKey);
  switch (kind) {
    case 'camera': {
      const data = raw.data;
      if (data?.useControllerLifetimeImpulse && data.controllerLifetimeImpulseDefinition) {
        const parsed = parseImpulse(
          {
            start: raw.start,
            end: raw.end,
            data: data.controllerLifetimeImpulseDefinition as Record<string, unknown>,
          },
          frameRate,
        );
        if (parsed) impulses.push(parsed);
      }
      break;
    }
    case 'cameraImpulse': {
      const parsed = parseImpulse(raw, frameRate);
      if (parsed) impulses.push(parsed);
      break;
    }
    case 'hitStop':
    case 'timeDilation':
    case 'ultimateTime': {
      const parsed = parseTimeScale(kind, raw, frameRate);
      if (parsed) timeScales.push(parsed);
      break;
    }
    case 'showHideActor': {
      const parsed = parseShowHideActor(raw, frameRate);
      if (parsed) actorVisibilities.push(parsed);
      break;
    }
  }
}

function readSkillDirectives(skill: HGRPSkill): {
  impulses: SkillCameraImpulseAction[];
  timeScales: SkillTimeScaleAction[];
  actorVisibilities: SkillActorVisibilityAction[];
} {
  const impulses: SkillCameraImpulseAction[] = [];
  const timeScales: SkillTimeScaleAction[] = [];
  const actorVisibilities: SkillActorVisibilityAction[] = [];
  const { frameRate } = skill;

  walkBranchActions(skill.actions, (action) => {
    collectDirective(
      action as unknown as RawActionLike,
      frameRate,
      '',
      impulses,
      timeScales,
      actorVisibilities,
    );
  });

  // `otherActions` stores count numbers in existing battle.json files and structured action lists
  // when serialized; skip plain numeric counts with zero work.
  if (skill.otherActions && typeof skill.otherActions === 'object') {
    for (const [key, value] of Object.entries(skill.otherActions as Record<string, unknown>)) {
      if (typeof value === 'number') continue;
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item && typeof item === 'object') {
            collectDirective(
              item as RawActionLike,
              frameRate,
              key,
              impulses,
              timeScales,
              actorVisibilities,
            );
          }
        }
      } else if (value && typeof value === 'object') {
        collectDirective(
          value as RawActionLike,
          frameRate,
          key,
          impulses,
          timeScales,
          actorVisibilities,
        );
      }
    }
  }

  return { impulses, timeScales, actorVisibilities };
}

/** Reads battle timeline directives (impulses, time-scales, actor visibility) synchronously. */
export function readSkillCameraDirectives(
  battle: HGRPBattle,
  skillIds: Iterable<string>,
): HGRPSkillCameraDirectives {
  const impulses = new Map<string, SkillCameraImpulseAction[]>();
  const timeScales = new Map<string, SkillTimeScaleAction[]>();
  const actorVisibilities = new Map<string, SkillActorVisibilityAction[]>();

  for (const skillId of new Set(skillIds)) {
    const skill = battle.skills[skillId];
    if (!skill) continue;
    const d = readSkillDirectives(skill);
    if (d.impulses.length > 0) impulses.set(skillId, d.impulses);
    if (d.timeScales.length > 0) timeScales.set(skillId, d.timeScales);
    if (d.actorVisibilities.length > 0) actorVisibilities.set(skillId, d.actorVisibilities);
  }

  return { impulses, timeScales, actorVisibilities };
}

async function loadTrack(assets: HGRPAssetSet, path: string): Promise<SkillCameraTrack> {
  const file = await assets.json<HGRPCameraTrack>(
    path,
    HGRP_CAMERA_TRACK_SCHEMA_VERSION,
    'hgrp-cook skill-cameras',
  );
  return {
    sampleRate: file.sampleRate,
    frameCount: file.frameCount,
    position: Float32Array.from(file.position),
    rotation: Float32Array.from(file.rotation),
    fov: file.fov ? Float32Array.from(file.fov) : null,
  };
}

/**
 * The camera actions of `skillIds`' timelines, their tracks loaded, on the frame `mount` gives
 * (the character root's, which the clips are authored in), together with camera impulses,
 * time-scale actions, and actor visibility windows. Never rejects: a track that fails to load
 * is logged and its actions left out.
 */
export async function loadHGRPSkillCameras(
  assets: HGRPAssetSet,
  folder: string,
  battle: HGRPBattle,
  skillIds: Iterable<string>,
  mount: SkillCameraMount,
): Promise<HGRPSkillCameras> {
  const skips = new Map<string, number>();
  const skip = (reason: string) => skips.set(reason, (skips.get(reason) ?? 0) + 1);
  const tracks = new Map<string, Promise<SkillCameraTrack | undefined>>();
  const trackOf = (path: string) => {
    let pending = tracks.get(path);
    if (!pending) {
      const file = `${folder}/${path}`;
      pending = assets.file(file)
        ? loadTrack(assets, file).catch((error: unknown) => {
            console.error(`[hgrp] ${folder}: skill camera ${path} failed to load`, error);
            return undefined;
          })
        : Promise.resolve(undefined);
      tracks.set(path, pending);
    }
    return pending;
  };

  const uniqueSkills = [...new Set(skillIds)];
  const directives = readSkillCameraDirectives(battle, uniqueSkills);
  const bySkill = new Map<string, SkillCameraAction[]>();
  await Promise.all(
    uniqueSkills.map(async (skillId) => {
      const skill = battle.skills[skillId];
      if (!skill) return;
      const read = await Promise.all(
        cameraActions(skill.actions, skip).map(
          async (action): Promise<SkillCameraAction | undefined> => {
            const camera = battle.cameras[action.key];
            if (!camera) return void skip(`camera key ${action.key} names no clip`);
            const yaw = yawInherit(action.data);
            if (!yaw)
              return void skip(`horizontalInheritType ${action.data.horizontalInheritType}`);
            const track = await trackOf(camera.track);
            if (!track) return void skip(`track ${camera.track} not published`);
            const { data } = action;
            const easeInTime = Number(data.easeInTime ?? 0);
            const easeOutTime = Number(data.easeOutTime ?? 0);
            return {
              start: action.start / skill.frameRate,
              duration: Number(data.duration),
              easeIn: data.easeIn && easeInTime > 0 ? easeInTime : 0,
              easeOut: data.easeOut && easeOutTime > 0 ? easeOutTime : 0,
              followPosition: !!data.followPosition,
              followRotation: !!data.followRotation,
              hideAllRendererEffect: !!data.hideAllRendererEffect,
              affectedByTimeScale: Boolean(data.affectedByTimeScale),
              yaw,
              pitch: pitchInherit(data),
              zoom: zoomInherit(data),
              track,
            };
          },
        ),
      );
      const actions = read.filter((action) => action !== undefined);
      if (actions.length > 0) bySkill.set(skillId, actions);
    }),
  );
  if (skips.size > 0) {
    console.log(`[hgrp] ${folder}: skill cameras left out —`, Object.fromEntries(skips));
  }
  return {
    bySkill,
    impulses: directives.impulses,
    timeScales: directives.timeScales,
    actorVisibilities: directives.actorVisibilities,
    mount,
  };
}
