// The cameras a controlled character's skills take over the view with (AnimatedCameraAction):
// the camera actions on the timelines of the skills its actions cast, with the tracks
// `HGRPBattle.cameras` names (hgrp-cook skill-cameras), become its SkillCameraComponent,
// which SkillCameraSystem plays while the follow camera follows it. A key the export names no
// clip for, or an inherit type the viewer cannot stand for, is left out and counted.
import type {
  SkillCameraAction,
  SkillCameraMount,
  SkillCameraTrack,
} from '@ecs/components/rendering/camera/SkillCameraComponent';
import type {
  HGRPBattle,
  HGRPCondition,
  HGRPSkillAction,
  HGRPTimelineAction,
} from '../formats/battle';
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
  mount: SkillCameraMount;
}

type CameraAction = Extract<HGRPSkillAction, { kind: 'camera' }>;

// A branch condition as the skill cameras' caster meets it: the character under control, in a
// scene with nothing for a camera's motion to run into. Undefined for one it cannot decide.
function cameraConditionHolds(condition: HGRPCondition): boolean | undefined {
  switch (condition.kind) {
    case 'mainCharacter':
    case 'skillCameraFree':
      return true;
    default:
      return undefined;
  }
}

// The camera actions a cast takes, through the sides of the branches it decides
function cameraActions(
  actions: readonly HGRPTimelineAction[],
  skip: (reason: string) => void,
): CameraAction[] {
  return actions.flatMap((action): CameraAction[] => {
    if (action.kind === 'camera') return [action];
    if (action.kind !== 'branch') return [];
    const held = action.conditions.map(cameraConditionHolds);
    const undecided = action.conditions.find((_, i) => held[i] === undefined);
    if (undecided) {
      if (cameraActions([...action.then, ...action.else], () => {}).length > 0) {
        skip(`branch on ${undecided.kind === 'other' ? undecided.name : undecided.kind}`);
      }
      return [];
    }
    return cameraActions(held.every(Boolean) ? action.then : action.else, skip);
  });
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
 * (the character root's, which the clips are authored in). Never rejects: a track that fails
 * to load is logged and its actions left out.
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

  const bySkill = new Map<string, SkillCameraAction[]>();
  await Promise.all(
    [...new Set(skillIds)].map(async (skillId) => {
      const skill = battle.skills[skillId];
      if (!skill) return;
      const read = await Promise.all(
        cameraActions(skill.actions, skip).map(
          async (action): Promise<SkillCameraAction | undefined> => {
            const camera = battle.cameras[action.key];
            if (!camera) return void skip(`camera key ${action.key} names no clip`);
            const { yaw } = action;
            if (yaw.kind === 'other') return void skip(`horizontalInheritType ${yaw.value}`);
            const track = await trackOf(camera.track);
            if (!track) return void skip(`track ${camera.track} not published`);
            return {
              start: action.start / skill.frameRate,
              duration: action.duration,
              easeOut: action.easeOut,
              followPosition: action.followPosition,
              followRotation: action.followRotation,
              yaw,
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
  return { bySkill, mount };
}
