import type { SkillDive } from '@ecs/components/combat/SkillMovesComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { SkeletonComponent } from '@ecs/components/rendering/SkeletonComponent';
import { ActiveCameraTag } from '@ecs/components/rendering/camera/ActiveCameraTag';
import { CameraControlComponent } from '@ecs/components/rendering/camera/CameraControlComponent';
import type { OrbitView } from '@ecs/components/rendering/camera/CameraControlTypes';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import {
  type ControlledCharacterOptions,
  type ControlledPlayback,
  leadSquad,
  releaseCharacterControl,
  switchSquadLeader,
  takeCharacterControl,
} from '@ecs/entities/controlledCharacter';
import { RootFrameComponent } from '@ecs/components/rendering/RootFrameComponent';
import { applyHGRPClipCloth } from '@hgrp/prefabs/animator';
import { CameraModeManager, type FollowView } from '@ecs/systems/rendering/CameraModeManager';
import { firstPersonOf, setFollowView } from '@ecs/systems/rendering/firstPerson';
import type { AnimationClip } from '@animation/clip/types';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import { cameraViews } from '../../ui/camera/views';
import type { Text } from '../../ui/i18n/text';
import { hgrpHooksByFire } from './fire';
import { leaveHGRPPreviewEyes } from './previewEyes';
import {
  homeHGRPCharacter,
  hgrpCharacterName,
  type HGRPStageCharacter,
  hgrpStage,
  hgrpContent,
} from './characters';
import {
  hgrpActionClips,
  hgrpLocomotionSet,
  hgrpPersonalityClips,
  LOCOMOTION_SLOTS,
  LOCOMOTION_STAND,
} from '@hgrp/readers/locomotion';
import type { HGRPLocomotionSlot } from '@hgrp/formats/clips';
import type { HGRPBattle, HGRPMontageClip } from '@hgrp/formats/battle';
import type { HGRPGameplaySettings } from '@hgrp/formats/gameplaySettings';
import type { LocomotionSet } from '@animation/locomotion/graph';
import type { MovementTuning } from '@ecs/components/movement/CharacterMovementComponent';
import { type HGRPCombat, hgrpCombat, type HGRPSwingSpeed } from '@hgrp/readers/combat';
import { measureStrafe } from '@animation/locomotion/measure';
import { rootRiseOf } from '@animation/locomotion/rootMotion';
import { handSpeedAt } from '@animation/humanoid/hands';
import { hgrpMotionSource } from '@hgrp/physique/physique';
import { hgrpBody, hgrpMovementTuning } from '@hgrp/readers/movement';
import { attachHGRPEyes } from '@hgrp/prefabs/eyes';
import { attachHGRPModeModels } from '@hgrp/prefabs/modeModels';
import { hgrpModeOpenings } from '@hgrp/readers/combat';
import { hgrpPlayingClip } from '@hgrp/prefabs/clipEffects';
import { attachHGRPSkillVfx, hasHGRPSkillVfx, setHGRPSkillCamera } from '@hgrp/prefabs/skills';
import { hgrpCharacterSkills, loadHGRPSkillEffects } from '@hgrp/prefabs/skills';
import {
  ensureHGRPClip,
  hasHGRPAvatar,
  type HGRPCharacter,
  hgrpPoolClipName,
} from '@hgrp/prefabs/character';
import { hgrpFollowSpeeds, hgrpSquadSetting } from '@hgrp/readers/squad';

// Control mode: one character on the stage walks, runs and sprints under the player's keys,
// with a third-person camera on it (design pose-graph §7). The locomotion is a body type's
// shared set (`_common/<bodyType>`): its in-place gait cycles, blended by ground speed at the
// gaits' speeds and kept in step by their phase curve, entered through a start
// toward the asked direction and left through a stop on the foot the cycle stands on; Space
// jumps off the foot the cycle stands on and lands back into the cycle or the stand. A tap of
// a direction key from a stand turns on the spot toward it. Up to three other characters on
// the stage make up its squad and follow it, each with its own locomotion set; the player can
// hand control to any of them, and the one let go follows in turn. A character's body type and the
// way it moves come from its battle data and the shared MovementSetting (@hgrp/readers/movement.ts); its
// attack combo and skill, from its skill data (@hgrp/readers/combat.ts).

const BODY_TYPE_FOLDER = /^_common\/([^/]+)$/;
// A squad: the character under control and up to three following it
export const HGRP_SQUAD_SIZE = 4;

interface SquadMember {
  character: HGRPStageCharacter;
  bodyType: string;
  // What the character played before, given back on exit
  playback: ControlledPlayback;
  // The point of the character the camera looks at while it is under control, model space
  lookAt: [number, number, number];
}

interface ControlSession {
  // In stage order: the order the squad is shown and numbered in
  members: SquadMember[];
  // The member under control
  leader: number;
  // The orbit view the camera returns to; a locked orbit keeps following its subject
  orbit: OrbitView | undefined;
  locked: boolean;
  // While time is stopped the camera can leave its subject for the orbit camera; the follow
  // view it left, to return to
  freeCamera: FollowView | undefined;
}

/** How far entering control mode has got with one squad member's clips and skill effects. */
export interface HGRPControlLoad {
  name: Text;
  clips: { done: number; total: number };
  effects: { done: number; total: number };
  // The effects are loaded and their pipelines compiling, which reports no progress of its own
  compiling: boolean;
  ready: boolean;
}

// Counts the pieces of one load as they are asked for and as they arrive
interface LoadCount {
  add(count: number): void;
  done(): void;
}

let session: ControlSession | undefined;
// What entering control mode waits for, member by member; undefined while it waits for nothing
let loading: readonly HGRPControlLoad[] | undefined;
const loadingListeners = new Set<() => void>();
const listeners = new Set<() => void>();

export function onHGRPControlChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit(): void {
  for (const listener of listeners) listener();
}

/** What entering control mode is loading, per squad member; undefined when it loads nothing. */
export function hgrpControlLoading(): readonly HGRPControlLoad[] | undefined {
  return loading;
}

export function onHGRPControlLoading(listener: () => void): () => void {
  loadingListeners.add(listener);
  return () => loadingListeners.delete(listener);
}

// The squad's load records, published as a fresh snapshot on every change
function trackLoading(members: readonly HGRPStageCharacter[]) {
  const records: HGRPControlLoad[] = members.map((member) => ({
    name: hgrpCharacterName(member),
    clips: { done: 0, total: 0 },
    effects: { done: 0, total: 0 },
    compiling: false,
    ready: false,
  }));
  const publish = () => {
    loading = records.map((record) => ({
      ...record,
      clips: { ...record.clips },
      effects: { ...record.effects },
    }));
    for (const listener of loadingListeners) listener();
  };
  const count = (part: { done: number; total: number }): LoadCount => ({
    add: (n) => {
      part.total += n;
      publish();
    },
    done: () => {
      part.done += 1;
      publish();
    },
  });
  publish();
  return {
    clips: (index: number) => count(records[index].clips),
    effects: (index: number) => count(records[index].effects),
    set: (index: number, state: Partial<Pick<HGRPControlLoad, 'compiling' | 'ready'>>) => {
      Object.assign(records[index], state);
      publish();
    },
    end: () => {
      loading = undefined;
      for (const listener of loadingListeners) listener();
    },
  };
}

/** The character under control and the locomotion set it moves with; undefined outside control mode. */
export function hgrpControlled(): { character: HGRPStageCharacter; bodyType: string } | undefined {
  const leader = session?.members[session.leader];
  return leader && { character: leader.character, bodyType: leader.bodyType };
}

/** The squad in control mode, in stage order, and which of them is under control. */
export function hgrpSquad():
  | { members: readonly HGRPStageCharacter[]; leader: number }
  | undefined {
  return (
    session && {
      members: session.members.map((member) => member.character),
      leader: session.leader,
    }
  );
}

/** Whether the character's body type must be chosen: it has no battle data to say. */
export function hgrpNeedsBodyType(character: HGRPStageCharacter): boolean {
  return character.source.battlePath === undefined;
}

/** The body types whose locomotion set is in the character's clip pool. */
export function hgrpBodyTypes(character: HGRPCharacter): string[] {
  const types = new Set<string>();
  for (const clip of character.source.clips) {
    const bodyType = BODY_TYPE_FOLDER.exec(clip.folder)?.[1];
    if (bodyType && clip.use?.kind === 'locomotion' && clip.use.slot === LOCOMOTION_STAND) {
      types.add(bodyType);
    }
  }
  return [...types].sort();
}

/** Whether the character can be controlled: it moves with humanoid clips, so needs an Avatar. */
export function canControlHGRPCharacter(character: HGRPStageCharacter): boolean {
  return Boolean(character.entity) && hasHGRPAvatar(character);
}

// The pool names of the clips filling `bodyType`'s locomotion slots
function locomotionClips(
  character: HGRPCharacter,
  bodyType: string,
): Map<HGRPLocomotionSlot, string> {
  const slots = new Map<HGRPLocomotionSlot, string>();
  for (const clip of character.source.clips) {
    if (clip.folder === `_common/${bodyType}` && clip.use?.kind === 'locomotion') {
      slots.set(clip.use.slot, clip.name);
    }
  }
  return slots;
}

function poolClipName(character: HGRPStageCharacter, clip: HGRPMontageClip): string {
  const name = hgrpPoolClipName(character, clip);
  if (!name)
    throw new Error(`[hgrp] ${character.label}: no clip ${clip.folder}/${clip.clip} in the pool`);
  return name;
}

function activeCamera(world: World): Entity | undefined {
  return world.getEntitiesWithComponents([ActiveCameraTag, CameraControlComponent])[0];
}

function modelOf(character: HGRPCharacter): GLTFModel | undefined {
  return assetRegistry.getAssetDescriptor<'gltf'>(character.assetId)?.rawData as
    | GLTFModel
    | undefined;
}

/** A character's body type's locomotion, its clips loaded, as takeCharacterControl takes it. */
export interface HGRPLocomotion {
  model: GLTFModel;
  battle: HGRPBattle | undefined;
  settings: HGRPGameplaySettings;
  set: LocomotionSet;
  // The set's clips, by their name in the character's pool
  byName: Map<string, AnimationClip>;
  pivot: readonly [number, number, number];
  body: { radius: number; height: number };
  // As it moves on its own or under the keys, following no one
  movement: MovementTuning;
}

/** Loads what moves `character` with `bodyType`'s locomotion. */
export async function loadHGRPLocomotion(
  character: HGRPCharacter,
  bodyType: string,
  progress?: LoadCount,
): Promise<HGRPLocomotion> {
  const [settings, battle] = await Promise.all([
    hgrpContent().gameplaySettings(),
    hgrpContent().battle(character.source.battlePath),
  ]);
  const model = modelOf(character);
  if (!character.entity || !model?.humanoid?.rig) {
    throw new Error(`[hgrp] ${character.label} has no Avatar to move its body with`);
  }
  const slots = locomotionClips(character, bodyType);
  const named = (slot: HGRPLocomotionSlot) => slots.get(slot)!;
  const wanted = LOCOMOTION_SLOTS.filter((slot) => slots.has(slot));
  const loaded = new Map<HGRPLocomotionSlot, AnimationClip>();
  progress?.add(wanted.length);
  await Promise.all(
    wanted.map(async (slot) => {
      const index = await ensureHGRPClip(hgrpContent(), character, named(slot));
      progress?.done();
      loaded.set(slot, model.animations![index]);
    }),
  );
  const set = hgrpLocomotionSet(bodyType, (slot) => loaded.get(slot), named);
  const byName = new Map([...loaded].map(([slot, clip]) => [named(slot), clip]));
  return {
    model,
    battle,
    settings,
    set,
    byName,
    pivot: character.anchor,
    body: hgrpBody(battle),
    movement: {
      ...hgrpMovementTuning(settings.movement, battle, { follower: false }),
      strafeSpeed: measureStrafe(set, (name) => byName.get(name)!, model.humanoid.rig.scale),
    },
  };
}

/**
 * What takeCharacterControl needs to move `character` with `bodyType`'s locomotion as a squad
 * member, its clips loaded: its attack combo and skills from its skill data, or for a
 * character without, its own clips by name, so it can lead; and the pace it keeps up at, so
 * it can follow. With `leader` it starts following that leader.
 */
async function controlOptions(
  character: HGRPStageCharacter,
  bodyType: string,
  leader: Entity | undefined,
  progress: LoadCount,
): Promise<ControlledCharacterOptions> {
  const {
    model,
    battle,
    settings,
    set: locomotion,
    byName,
    pivot,
    body,
    movement,
  } = await loadHGRPLocomotion(character, bodyType, progress);
  const own = character.source.clips.filter((clip) => clip.own);
  const combat: HGRPCombat | undefined = battle
    ? hgrpCombat(battle, (clip) => poolClipName(character, clip))
    : undefined;
  if (combat && combat.notes.length > 0) {
    console.info(`[hgrp] ${character.label} control:`, combat.notes);
  }
  const actions = combat ? { ...combat, skills: combat.parts } : hgrpActionClips(own);
  const personality = hgrpPersonalityClips(own);
  const clips = new Set([
    ...[...Object.values(actions.skills), combat?.plunge?.parts ?? []]
      .flat()
      .map((part) => part.clip),
    ...(combat?.stances ?? []).flatMap((mode) => [mode.stand, ...Object.values(mode.dodge ?? {})]),
    ...Object.values(personality),
  ]);
  progress.add(clips.size);
  await Promise.all(
    [...clips].map(async (name) => {
      // The index is into the clip list as it stands once the clip is attached: an attach
      // replaces the list
      const index = await ensureHGRPClip(hgrpContent(), character, name);
      progress.done();
      byName.set(name, model.animations![index]);
    }),
  );
  // The blades' sweeps keep to the swings the loaded clips draw: the combat read again, now
  // that it can measure them
  const swing: HGRPSwingSpeed = (clip, time) => {
    const played = byName.get(poolClipName(character, clip));
    return played && handSpeedAt(played, time);
  };
  const hooks = battle
    ? hgrpCombat(battle, (clip) => poolClipName(character, clip), undefined, swing).hooks
    : undefined;
  const { plunge } = combat ?? {};
  const dive: SkillDive | undefined = plunge && {
    ...plunge.dive,
    descends: rootRiseOf(byName.get(plunge.parts[0].clip)!) < 0,
  };
  return {
    name: `locomotion ${bodyType}`,
    set: {
      ...locomotion,
      personality,
      modes: combat?.stances,
      actions: {
        ...locomotion.actions,
        skills: actions.skills,
        combo: actions.combo,
        keys: actions.keys,
        jumps: combat?.jumps,
        plunge: combat?.plunge,
      },
    },
    combo: combat?.timing,
    holds: combat?.holds,
    combat: combat && {
      slots: { ...combat.slots, allows: combat.allows },
      modes: combat.modes,
      hooks: hgrpHooksByFire(hooks ?? combat.hooks),
      moves: combat.moves,
      dives: plunge && dive && new Map([[plunge.skill, dive]]),
      body: { ...hgrpMotionSource(character), jumpHeight: movement.jumpHeight },
    },
    clip: (name) => {
      const clip = byName.get(name);
      if (!clip) throw new Error(`[hgrp] ${character.label}: ${name} did not load`);
      return clip;
    },
    pivot,
    body,
    movement,
    squad: {
      follow: hgrpMovementTuning(settings.movement, battle, { follower: true }),
      speeds: hgrpFollowSpeeds(settings.aiFollow, battle),
      leader,
    },
  };
}

/**
 * The body type whose locomotion set `character` moves with: its own (battle.json's body type
 * clip set); for a character without battle data the one `asked`, else the one last chosen
 * for it, else `fallback`.
 */
export async function hgrpBodyTypeOf(
  character: HGRPCharacter,
  asked?: string,
  fallback?: string,
): Promise<string> {
  const own = (await hgrpContent().battle(character.source.battlePath))?.clipSet;
  const chosen = character.bodyType;
  const available = hgrpBodyTypes(character);
  const bodyType =
    own ?? asked ?? (chosen && available.includes(chosen) ? chosen : undefined) ?? fallback;
  if (!bodyType)
    throw new Error(`[hgrp] ${character.label} has no battle data: choose a body type`);
  if (!available.includes(bodyType)) {
    throw new Error(`[hgrp] ${character.label}: no ${bodyType} locomotion set in the clip pool`);
  }
  character.bodyType = bodyType;
  return bodyType;
}

/**
 * Puts `character` under the player's control, moving with its body type's locomotion
 * (`bodyType` for a character without battle data), and up to three other characters on the
 * stage that can move into its squad, following it: their clips and skill effects load first,
 * the characters keep what they play until they are there. Another character under control is
 * let go first. A follower that fails to load stays on the stage.
 */
export async function enterHGRPControl(
  world: World,
  character: HGRPStageCharacter,
  asked?: string,
): Promise<void> {
  const bodyType = await hgrpBodyTypeOf(character, asked);
  const entity = character.entity;
  if (!entity) throw new Error(`[hgrp] ${character.label} is not loaded`);
  const others = hgrpStage.characters
    .filter((other) => other !== character && other.visible && canControlHGRPCharacter(other))
    .slice(0, HGRP_SQUAD_SIZE - 1);
  const team = hgrpStage.characters.filter(
    (member) => member === character || others.includes(member),
  );
  const tracker = trackLoading(team);
  const prepared = await Promise.allSettled(
    team.map(async (member, index) => {
      const leads = member === character;
      const memberBodyType = leads ? bodyType : await hgrpBodyTypeOf(member, undefined, bodyType);
      const [options, skills] = await Promise.all([
        controlOptions(member, memberBodyType, leads ? undefined : entity, tracker.clips(index)),
        // Control mode casts any skill on a key: every effect is loaded and compiled first
        hgrpCharacterSkills(hgrpContent(), member).then(async (skills) => {
          if (skills) {
            await loadHGRPSkillEffects(hgrpContent(), member, skills, undefined, {
              progress: tracker.effects(index),
              compiling: () => tracker.set(index, { compiling: true }),
            });
          }
          return skills;
        }),
        // The models its modes draw it with, hidden until a mode is on
        hgrpContent()
          .battle(member.source.battlePath)
          .then((battle) => battle && attachHGRPModeModels(world, member, battle)),
      ]);
      const lookAt: [number, number, number] = [
        member.anchor[0],
        headHeight(member, modelOf(member)!),
        member.anchor[2],
      ];
      tracker.set(index, { compiling: false, ready: true });
      return { member, bodyType: memberBodyType, options, skills, lookAt };
    }),
  ).finally(tracker.end);
  const leading = prepared[team.indexOf(character)];
  if (leading.status === 'rejected') throw leading.reason;
  const squad = hgrpSquadSetting(await hgrpContent().gameplaySettings());

  if (session) exitHGRPControl(world);
  const eyes = leaveHGRPPreviewEyes(world);

  const camera = activeCamera(world);
  const orbit = camera?.tryGetComponent(CameraControlComponent)?.getOrbitGoal();
  const locked = cameraViews().isLocked();
  const members: SquadMember[] = [];
  const join = ({ member, bodyType, options, skills, lookAt }: typeof leading.value) => {
    const playback = takeCharacterControl(world, member.entity!, options);
    applyHGRPClipCloth(member);
    // Under control the character moves itself: no longer carried from a home
    member.entity!.removeComponent(RootFrameComponent.componentName);
    if (!hasHGRPSkillVfx(member)) attachHGRPSkillVfx(world, member, skills);
    setHGRPSkillCamera(world, member, skills);
    attachHGRPEyes(world, member.entity!, modelOf(member)!, member.headJoint);
    members.push({ character: member, bodyType, playback, lookAt });
  };
  // The leader first: the followers name it
  join(leading.value);
  leadSquad(world, entity, squad, squadUnit(character));
  prepared.forEach((result, index) => {
    const member = team[index];
    if (member === character) return;
    if (result.status === 'rejected') {
      console.error(`[hgrp] ${member.label} cannot follow:`, result.reason);
      return;
    }
    // takeCharacterControl leaves the entity as it was when it throws: the squad goes on
    // without this one, and the leader stays under control
    try {
      join(result.value);
    } catch (error) {
      console.error(`[hgrp] ${member.label} cannot follow:`, error);
    }
  });
  members.sort((a, b) => team.indexOf(a.character) - team.indexOf(b.character));
  session = {
    members,
    leader: members.findIndex((member) => member.character === character),
    orbit,
    locked,
    freeCamera: undefined,
  };

  if (camera) {
    const view = session.orbit;
    CameraModeManager.switchToFollowMode(
      world,
      camera,
      {
        target: entity.id,
        offset: members[session.leader].lookAt,
        lockPointer: true,
        ...CameraModeManager.followZoomRangeFor(camera, entity),
      },
      { yaw: view?.azimuth ?? 0, pitch: view?.elevation ?? 0.2 },
    );
    if (eyes) {
      // On from the eyes the preview looked out of: the way the character faces
      camera
        .getComponent<CameraControlComponent>(CameraControlComponent.componentName)
        .getFollowState()!.yaw =
        entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName).rotation[1] +
        Math.PI;
      setFollowView(world, camera, 'first');
    }
  }
  emit();
}

/**
 * Hands control to the squad's `index`th member (stage order): the player's keys move it,
 * the camera turns to it, and the one let go follows it with the rest. Each keeps where it is
 * and what it plays.
 */
function switchSquad(world: World, index: number): void {
  const next = session?.members[index];
  const entity = next?.character.entity;
  if (!session || !next || !entity || index === session.leader) return;
  switchSquadLeader(world, entity, squadUnit(next.character));
  session.leader = index;
  // The look-at point eases over to the new target by the follow camera's damping
  const camera = activeCamera(world);
  camera?.tryGetComponent(CameraControlComponent)?.updateConfig({
    follow: {
      target: entity.id,
      offset: next.lookAt,
      ...CameraModeManager.followZoomRangeFor(camera, entity),
    },
  });
  emit();
}

/**
 * Stops or resumes time in control mode: the squad, its skills, effects and particles hold
 * where they are and the player's presses are not taken, while the camera stays free to
 * orbit and zoom (World.setTimeStopped). Leaving control mode resumes it.
 */
function stopTime(world: World, stopped: boolean): void {
  if (!session || world.isTimeStopped() === stopped) return;
  // Time runs only under the follow camera: the player's keys move the character again
  if (!stopped) freeCamera(world, false);
  world.setTimeStopped(stopped);
  emit();
}

/**
 * Slows down or speeds up time in control mode (World.setTimeScale): the squad's animation,
 * movement, skills, effects and particles all run at `scale` times real time, the camera at
 * real time. Leaving control mode puts it back to 1.
 */
function scaleTime(world: World, scale: number): void {
  if (!session || world.getTimeScale() === scale) return;
  world.setTimeScale(scale);
  emit();
}

// What the player does to the squad and to time in control mode changes the run: each goes
// through the world's replay commands, so a recorded run logs it where it happened and a played
// one makes it there (ReplaySession.command)
const COMMANDS = {
  'hgrp.squad': switchSquad,
  'hgrp.timeStopped': stopTime,
  'hgrp.timeScale': scaleTime,
  'hgrp.freeCamera': freeCamera,
  'hgrp.firstPerson': firstPerson,
} as const;

/** Defines the control mode's replay commands on `world`; returns their removal. */
export function installHGRPControlCommands(world: World): () => void {
  const removals = Object.entries(COMMANDS).map(([name, run]) =>
    world.replay.defineCommand(name, (value: never) => run(world, value)),
  );
  return () => removals.forEach((remove) => remove());
}

/** switchSquad as the player does it: a replay command. */
export function switchHGRPControl(world: World, index: number): void {
  world.replay.command('hgrp.squad', index);
}

/** stopTime as the player does it: a replay command. */
export function setHGRPTimeStopped(world: World, stopped: boolean): void {
  world.replay.command('hgrp.timeStopped', stopped);
}

/** scaleTime as the player does it: a replay command. */
export function setHGRPTimeScale(world: World, scale: number): void {
  world.replay.command('hgrp.timeScale', scale);
}

/** freeCamera as the player does it: a replay command. */
export function setHGRPFreeCamera(world: World, free: boolean): void {
  world.replay.command('hgrp.freeCamera', free);
}

/** Whether the camera has left the character under control for the orbit camera. */
export function hgrpFreeCamera(): boolean {
  return session?.freeCamera !== undefined;
}

/**
 * While time is stopped, hands the camera from the follow camera to the orbit camera, from
 * the view it has, so it can move around the stopped scene on its own; `free` false gives it
 * back to the follow camera where it left it.
 */
function freeCamera(world: World, free: boolean): void {
  if (!session || hgrpFreeCamera() === free || (free && !world.isTimeStopped())) return;
  const camera = activeCamera(world);
  if (!camera) return;
  if (free) {
    const handoff = CameraModeManager.followToOrbit(world, camera);
    if (!handoff) return;
    session.freeCamera = handoff.follow;
    cameraViews().setPose(handoff.orbit, { animate: false });
  } else {
    CameraModeManager.orbitToFollow(world, camera, session.freeCamera!);
    session.freeCamera = undefined;
  }
  emit();
}

/** Whether the camera sees from the eyes of the character under control. */
export function hgrpFirstPerson(world: World): boolean {
  const control = session && activeCamera(world)?.tryGetComponent(CameraControlComponent);
  return !!control && firstPersonOf(world, control) !== undefined;
}

/**
 * Puts the camera at the eyes of the character under control, or back behind it. A freed camera
 * and one a skill's camera holds stay where they are.
 */
function firstPerson(world: World, first: boolean): void {
  const camera = session && activeCamera(world);
  if (camera) setFollowView(world, camera, first ? 'first' : 'third');
}

/** firstPerson as the player does it: a replay command. */
export function setHGRPFirstPerson(world: World, first: boolean): void {
  world.replay.command('hgrp.firstPerson', first);
}

// World units per metre of the squad's formation led by `character`
function squadUnit(character: HGRPStageCharacter): number {
  return hgrpStage.globalScale * character.scale;
}

/**
 * Gives `character` the effects of the skills its clips play by hand (the preview), and the models
 * the modes they open draw it with, once they have loaded; the skills keep the user's camera.
 */
export async function previewHGRPSkills(
  world: World,
  character: HGRPStageCharacter,
  clip: string,
): Promise<void> {
  const skills = await hgrpCharacterSkills(hgrpContent(), character);
  if (!hasHGRPSkillVfx(character)) attachHGRPSkillVfx(world, character, skills);
  // Only the skills the clip casts: a character's whole set of effects is hundreds of textures
  const casts = skills?.byClip[clip];
  if (skills && casts?.length) {
    const battle = await hgrpContent().battle(character.source.battlePath);
    const openings = battle && hgrpModeOpenings(battle);
    await Promise.all([
      loadHGRPSkillEffects(
        hgrpContent(),
        character,
        skills,
        casts.map((part) => part.skill),
      ),
      battle && casts.some((part) => openings?.has(part.skill))
        ? attachHGRPModeModels(world, character, battle)
        : undefined,
    ]);
  }
}

/**
 * Loads the skill effects `character` can play as it stands: every skill's under control, else
 * those of the clip it plays. Nothing for one whose skills were never asked for.
 */
export async function loadHGRPPlayedSkillEffects(character: HGRPStageCharacter): Promise<void> {
  const skills = await character.skills;
  if (!skills) return;
  const controlled = session?.members.some((member) => member.character === character);
  const casts = skills.byClip[hgrpPlayingClip(character)] ?? [];
  const played = controlled ? undefined : casts.map((part) => part.skill);
  await loadHGRPSkillEffects(hgrpContent(), character, skills, played);
}

/**
 * Takes `character` out of control mode: the character under control ends it, a follower
 * leaves the squad and goes back to its row slot and what it played.
 */
export function releaseHGRPCharacter(world: World, character: HGRPStageCharacter): void {
  if (!session) return;
  const index = session.members.findIndex((member) => member.character === character);
  if (index < 0) return;
  if (index === session.leader) {
    exitHGRPControl(world);
    return;
  }
  const [member] = session.members.splice(index, 1);
  if (index < session.leader) session.leader -= 1;
  giveBack(world, member);
  emit();
}

// The character keeps its skills for the preview, without their camera
function giveBack(world: World, { character, playback }: SquadMember): void {
  setHGRPSkillCamera(world, character, undefined);
  if (character.entity) releaseCharacterControl(character.entity, playback);
  applyHGRPClipCloth(character);
  homeHGRPCharacter(world, character);
}

/** Gives the characters back to the stage: their row slots, what they played and the orbit camera. */
export function exitHGRPControl(world: World): void {
  if (!session) return;
  const { members, orbit, locked } = session;
  session = undefined;
  // What the characters are given back to plays on the world's clock
  world.setTimeStopped(false);
  world.setTimeScale(1);
  for (const member of members) giveBack(world, member);

  const camera = activeCamera(world);
  if (camera) {
    CameraModeManager.switchToOrbitMode(camera);
    if (orbit) {
      const { target, ...angles } = orbit;
      cameraViews().setPose(locked ? angles : { ...angles, target }, { animate: false });
    }
  }
  emit();
}

// Height of the head joint in the character's model space, as it stands now
function headHeight(character: HGRPStageCharacter, model: GLTFModel): number {
  const index = model.nodes?.findIndex((node) => node.name === character.headJoint) ?? -1;
  const worlds = character.entity?.tryGetComponent(SkeletonComponent)?.worldMatrices;
  if (index < 0 || !worlds) {
    throw new Error(`[hgrp] ${character.label} has no posed head joint`);
  }
  return worlds[index * 16 + 13];
}
