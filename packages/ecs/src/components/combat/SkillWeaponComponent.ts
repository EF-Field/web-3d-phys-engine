import type { AnimParamWrite } from '@animation/graph/program';
import { Component } from '../../core/ecs/Component';

/**
 * What a weapon's own animation graph gets during a cast: `set` when the cast reaches `start`,
 * `onEnd` when it reaches `end`, `onInterrupt` when it stops between the two (seconds into the
 * cast).
 */
export interface SkillWeaponAnimation {
  start: number;
  end: number;
  set: AnimParamWrite;
  onEnd?: AnimParamWrite;
  onInterrupt?: AnimParamWrite;
}

/** Where the weapon is carried: a node of the host's model and the socket below it. */
export interface SkillWeaponMount {
  node: number;
  local: Float32Array;
}

/** A mount for each of the host's weapon states; a state the weapon has no node in has none. */
export interface SkillWeaponMounts {
  idle?: SkillWeaponMount;
  fight?: SkillWeaponMount;
}

/** What one skill's timeline does to the weapon. */
export interface SkillWeaponTimeline {
  // From `start` seconds into the cast on the weapon shows or hides, until the cast ends; in
  // timeline order, so the last one begun holds
  visibility: readonly { start: number; visible: boolean }[];
  animations: readonly SkillWeaponAnimation[];
  // From `start` to `end` seconds into the cast the weapon is carried here instead, in the
  // states the move names (the last one begun holds)
  mounts: readonly (SkillWeaponMounts & { start: number; end: number })[];
}

export interface SkillWeaponProps {
  // The entity whose casts (SkillCastComponent) drive the weapon, and whose clips tell its
  // weapon state
  host: string;
  // The index the host's skills address the weapon by
  index: number;
  // Its own mount points, by name, on its model; one it lacks stands on its root
  points?: ReadonlyMap<string, SkillWeaponMount>;
  // Where it is carried in each weapon state when no cast moves it
  mounts: SkillWeaponMounts;
  bySkill: ReadonlyMap<string, SkillWeaponTimeline>;
  // Whether the weapon shows when no cast says otherwise, in the host's idle and fight states
  shown: { idle: boolean; fight: boolean };
  // The host is in its fight state while the clip it plays carries any of these tags
  fightTags: readonly string[];
  // The clips the weapon is not in the scene in, by their tags, whatever else says it is
  absentIn?: readonly string[];
}

/**
 * A weapon that a character's skills show, hide, animate and move (SkillWeaponSystem): the
 * client's CharWeaponVisibleAction, CharWeaponAnimationAction and ModifyWeaponMountPoint on a
 * weapon with its own Animator, such as a mount the character rides in a skill. The weapon entity carries this, its own animation
 * graph and its render component.
 */
export class SkillWeaponComponent extends Component {
  static componentName = 'SkillWeapon';

  host = '';
  index = 0;
  points: ReadonlyMap<string, SkillWeaponMount> = new Map();
  mounts: SkillWeaponMounts = {};
  bySkill: ReadonlyMap<string, SkillWeaponTimeline> = new Map();
  shown = { idle: false, fight: false };
  fightTags: readonly string[] = [];
  absentIn: readonly string[] = [];
  // The host's cast as last seen: its count, its skill and how far it had played
  seenCast = 0;
  seenSkill: string | undefined = undefined;
  seenElapsed = Number.NEGATIVE_INFINITY;
  // Whether the timeline / idle-fight rule showed it last frame: Unity resets an Animator when its object is enabled
  wasShown = false;

  constructor(props: SkillWeaponProps) {
    super(SkillWeaponComponent.componentName);
    this.assign(props);
  }

  private assign(props: SkillWeaponProps): void {
    this.host = props.host;
    this.index = props.index;
    this.points = props.points ?? new Map();
    this.mounts = props.mounts;
    this.bySkill = props.bySkill;
    this.shown = { ...props.shown };
    this.fightTags = props.fightTags;
    this.absentIn = props.absentIn ?? [];
  }

  recreate(props: SkillWeaponProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.host = '';
    this.index = 0;
    this.points = new Map();
    this.mounts = {};
    this.bySkill = new Map();
    this.shown = { idle: false, fight: false };
    this.fightTags = [];
    this.absentIn = [];
    this.seenCast = 0;
    this.seenSkill = undefined;
    this.seenElapsed = Number.NEGATIVE_INFINITY;
    this.wasShown = false;
  }
}
