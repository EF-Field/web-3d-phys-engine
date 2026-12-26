import type { AnimationClip } from '@animation/clip/types';
import { AnimGraphInstance, compileAnimGraph } from '@animation/graph/program';
import {
  ACTION_PARAMS,
  type ActionPart,
  COMBO_OPEN_PARAM,
  COMBO_PARAM,
  LOCOMOTION_PARAMS,
  locomotionGraph,
  type LocomotionSet,
  TURN_IN_PLACE_PARAMS,
} from '@animation/locomotion/graph';
import {
  AttackComboComponent,
  type AttackComboTiming,
} from '../components/combat/AttackComboComponent';
import {
  type CombatHook,
  type CombatModeDef,
  CombatStatesComponent,
} from '../components/combat/CombatStatesComponent';
import { CastEffectsComponent } from '../components/combat/CastEffectsComponent';
import {
  MotionSourceComponent,
  type MotionSourceProps,
} from '../components/combat/MotionSourceComponent';
import {
  type SkillDive,
  SkillMovesComponent,
  type SkillMoveWindow,
} from '../components/combat/SkillMovesComponent';
import {
  SkillSlotsComponent,
  type SkillSlotsProps,
} from '../components/combat/SkillSlotsComponent';
import {
  CharacterMovementComponent,
  type MovementTuning,
} from '../components/movement/CharacterMovementComponent';
import { LocomotionAnimComponent } from '../components/movement/LocomotionAnimComponent';
import { MoveIntentComponent } from '../components/movement/MoveIntentComponent';
import { WanderComponent, type WanderProps } from '../components/movement/WanderComponent';
import { PlayerControlComponent } from '../components/movement/PlayerControlComponent';
import {
  type FollowSpeeds,
  SquadComponent,
  type SquadSetting,
} from '../components/movement/SquadComponent';
import { SquadFollowerComponent } from '../components/movement/SquadFollowerComponent';
import { ColliderComponent } from '../components/physics/ColliderComponent';
import { Transform3DComponent } from '../components/physics/Transform3DComponent';
import { SquadMemberComponent, type SquadRoles } from '../components/movement/SquadMemberComponent';
import { AnimGraphComponent } from '../components/rendering/AnimGraphComponent';
import { FootIKComponent } from '../components/rendering/FootIKComponent';
import { WakeEmitterComponent, type WakePoint } from '../components/physics/WakeEmitterComponent';
import {
  StrikingLimbsComponent,
  type StrikingLimbsProps,
} from '../components/combat/StrikingLimbsComponent';
import { RootMotionComponent } from '../components/rendering/RootMotionComponent';
import type { Entity } from '../core/ecs/Entity';
import type { World } from '../core/ecs/World';
import { unloadCombatStates } from '../systems/combat/combatStates';

// The parts of a humanoid whose motion stirs the air: feet and hands, and the body around the
// hips; radii in metres
const HUMANOID_WAKE: WakePoint[] = [
  { bone: 'LeftFoot', local: [0, 0, 0], radius: 0.3 },
  { bone: 'RightFoot', local: [0, 0, 0], radius: 0.3 },
  { bone: 'LeftHand', local: [0, 0, 0], radius: 0.2 },
  { bone: 'RightHand', local: [0, 0, 0], radius: 0.2 },
  { bone: 'Hips', local: [0, 0, 0], radius: 0.6 },
];

// A humanoid's fists: the forearm on past the wrist by about a hand, a fist's half width thick;
// each with the forearm and hand's share of the body's mass (Winter's segment tables, ~2.2%)
const HUMANOID_FISTS = {
  limbs: [
    { from: 'LeftLowerArm', to: 'LeftHand', reach: 0.35, radius: 0.05 },
    { from: 'RightLowerArm', to: 'RightHand', reach: 0.35, radius: 0.05 },
  ],
  share: 0.022,
} satisfies StrikingLimbsProps;

export interface ControlledCharacterOptions {
  // The graph's name, for its errors
  name: string;
  set: LocomotionSet;
  // A clip of the set by its name there; every name in the set must resolve
  clip: (name: string) => AnimationClip;
  // The model-space point the character stands on and turns about
  pivot: readonly [number, number, number];
  // Its body in the collision world, an upright capsule standing on the pivot, in its model
  // units; without one nothing stops it
  body?: { radius: number; height: number };
  // How it moves under the player's keys, in its model units; the set's cycles are blended at
  // the gaits' speeds
  movement: MovementTuning;
  // The timing of each of the set's attack segments, in combo order. Without it a segment
  // chains to the following one for as long as it plays, and an attack cuts it short at once.
  combo?: readonly AttackComboTiming[];
  // Graph states that hold the player off for their first seconds (LocomotionAnimComponent.holds)
  holds?: Readonly<Record<string, number>>;
  // What its keys cast (SkillSlotsComponent; the skills each key may cast are the set's), its
  // combat modes and the hooks its skills and modes run on the states of its combat — open and
  // close modes, change the keys (CombatStatesComponent) — and the windows of its skills it
  // moves in and the skills that drop it from the air (SkillMovesComponent)
  combat?: {
    slots: Omit<SkillSlotsProps, 'keys'>;
    modes?: readonly CombatModeDef[];
    hooks?: readonly CombatHook[];
    moves?: ReadonlyMap<string, readonly SkillMoveWindow[]>;
    dives?: ReadonlyMap<string, SkillDive>;
    // The character as what moves, for the momentum its moves give the world
    body?: MotionSourceProps;
  };
  // A squad member: how it moves following the squad's leader (at the same gait speeds) and
  // how fast it keeps up by its distance. With `leader` it starts following that leader
  // (SquadFollowSystem drives it); without, the player's keys drive it (PlayerControlSystem).
  // switchSquadLeader hands the lead between members.
  squad?: { follow: MovementTuning; speeds: FollowSpeeds; leader?: Entity };
  // On its own instead of under the keys or in a squad: it wanders (WanderSystem)
  wander?: WanderProps;
}

/** What the entity played before it was put under control. */
export type ControlledPlayback = Pick<
  AnimGraphComponent,
  'graph' | 'over' | 'pick' | 'playing' | 'speed'
>;

// The components control adds, and takes away again
const CONTROL_COMPONENTS = [
  FootIKComponent,
  WakeEmitterComponent,
  StrikingLimbsComponent,
  MoveIntentComponent,
  ColliderComponent,
  PlayerControlComponent,
  WanderComponent,
  CharacterMovementComponent,
  LocomotionAnimComponent,
  RootMotionComponent,
  AttackComboComponent,
  SkillSlotsComponent,
  CombatStatesComponent,
  CastEffectsComponent,
  MotionSourceComponent,
  SkillMovesComponent,
  SquadFollowerComponent,
  SquadComponent,
  SquadMemberComponent,
] as const;

/**
 * Puts a skinned entity under the player's keys, moving with a locomotion set: its graph
 * replaces what the entity plays, and the movement components join it (PlayerControlSystem →
 * LocomotionAnimSystem → CharacterMovementSystem drive it from then on); with `wander` it goes about
 * on its own (WanderSystem). With a squad leader
 * it is a follower instead, moved by SquadFollowSystem after that leader. Returns what the
 * entity played, for releaseCharacterControl.
 */
export function takeCharacterControl(
  world: World,
  entity: Entity,
  options: ControlledCharacterOptions,
): ControlledPlayback {
  const { set, movement, squad } = options;
  const { graph, jumps, turns, actions, combo, continues } = locomotionGraph(
    options.name,
    set,
    movement.gaitSpeeds,
  );
  const program = compileAnimGraph(graph);
  const comboSkills = set.actions?.combo ?? [];
  const timing =
    options.combo ?? untimedCombo(comboSkills, set.actions?.skills ?? {}, options.clip);
  if (timing.length !== combo.length) {
    throw new Error(`${options.name}: ${timing.length} combo timings for ${combo.length} segments`);
  }
  const segments = combo.map((states, i) => ({ ...timing[i], skill: comboSkills[i], states }));
  // A set without jumps cannot leave the ground
  const grounded = (tuning: MovementTuning) => (jumps ? tuning : { ...tuning, jumpHeight: 0 });
  const roles: SquadRoles | undefined = squad && {
    lead: grounded(movement),
    follow: grounded(squad.follow),
    speeds: squad.speeds,
  };

  // Everything above may throw; nothing below does, so a failed call leaves the entity as it was
  const anim = entity.getComponent<AnimGraphComponent>(AnimGraphComponent.componentName);
  const previous: ControlledPlayback = {
    graph: anim.graph,
    over: anim.over,
    pick: anim.pick,
    playing: anim.playing,
    speed: anim.speed,
  };
  anim.graph = new AnimGraphInstance(program);
  anim.over = undefined;
  anim.pick = undefined;
  anim.playing = true;
  anim.speed = 1;

  entity.addComponent(world.createComponent(MoveIntentComponent, {}));
  entity.addComponent(
    options.wander
      ? world.createComponent(WanderComponent, options.wander)
      : squad?.leader
        ? world.createComponent(SquadFollowerComponent, {
            leader: squad.leader.id,
            speeds: squad.speeds,
          })
        : world.createComponent(PlayerControlComponent, {}),
  );
  entity.addComponent(
    world.createComponent(CharacterMovementComponent, {
      tuning: roles && squad?.leader ? roles.follow : grounded(movement),
      pivot: [options.pivot[0], options.pivot[1], options.pivot[2]],
    }),
  );
  if (options.body) {
    // In world units: the scale the entity is drawn at when it is taken
    const scale = entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName)
      .scale[0];
    entity.addComponent(
      world.createComponent(ColliderComponent, {
        shape3D: {
          kind: 'capsule',
          radius: options.body.radius * scale,
          height: options.body.height * scale,
          // A squad's members pass through one another; one on its own stands in the way
          blocks: options.wander !== undefined,
        },
      }),
    );
    // A body that stands on the collision world's ground plants its feet on it
    entity.addComponent(world.createComponent(FootIKComponent, {}));
    // and stirs the air around it as it moves
    entity.addComponent(world.createComponent(WakeEmitterComponent, { points: HUMANOID_WAKE }));
    // and strikes with its fists in a sweep that no drawn weapon of its makes
    entity.addComponent(world.createComponent(StrikingLimbsComponent, HUMANOID_FISTS));
  }
  if (roles) entity.addComponent(world.createComponent(SquadMemberComponent, roles));
  entity.addComponent(
    world.createComponent(LocomotionAnimComponent, {
      params: {
        ...LOCOMOTION_PARAMS,
        ...(turns ? { turnInPlace: TURN_IN_PLACE_PARAMS } : {}),
        ...(actions ? ACTION_PARAMS : {}),
      },
      continues,
      holds: options.holds,
    }),
  );
  entity.addComponent(world.createComponent(RootMotionComponent, {}));
  if (segments.length > 0) {
    entity.addComponent(
      world.createComponent(AttackComboComponent, {
        param: COMBO_PARAM,
        openParam: COMBO_OPEN_PARAM,
        segments,
      }),
    );
  }
  const { combat } = options;
  if (combat) {
    entity.addComponent(
      world.createComponent(SkillSlotsComponent, {
        ...combat.slots,
        keys: set.actions?.keys ?? {},
      }),
    );
    entity.addComponent(
      world.createComponent(CombatStatesComponent, { modes: combat.modes, hooks: combat.hooks }),
    );
    entity.addComponent(world.createComponent(CastEffectsComponent, undefined));
    if (combat.body) {
      entity.addComponent(world.createComponent(MotionSourceComponent, combat.body));
    }
    if (combat.moves || combat.dives) {
      entity.addComponent(
        world.createComponent(SkillMovesComponent, {
          bySkill: combat.moves ?? new Map(),
          dives: combat.dives,
        }),
      );
    }
  }
  return previous;
}

// Each segment chains to the following one while it plays, and lets any attack in at once
function untimedCombo(
  combo: readonly string[],
  skills: Readonly<Record<string, readonly ActionPart[]>>,
  clip: (name: string) => AnimationClip,
): AttackComboTiming[] {
  return combo.map((skill, i) => {
    const seconds = (skills[skill] ?? []).reduce(
      (sum, part) =>
        sum + (((part.to ?? 1) - (part.from ?? 0)) * clip(part.clip).duration) / (part.speed ?? 1),
      0,
    );
    return {
      chains: [{ start: 0, end: seconds, next: (i + 1) % combo.length }],
      exclusive: 0,
      allows: [],
    };
  });
}

/**
 * Makes the entity a squad's leader: the characters following it (takeCharacterControl's
 * `squad.leader`) keep the formation of `setting`, whose metres are `unit` world units.
 */
export function leadSquad(world: World, leader: Entity, setting: SquadSetting, unit: number): void {
  leader.addComponent(world.createComponent(SquadComponent, { setting, unit }));
}

/**
 * Hands the lead of a squad to `member`, one of its followers: the player's keys move it from
 * now on, with its leading movement, and the squad keeps its formation (in metres of `unit`
 * world units) around it; the old leader and every other follower follow it. Each keeps
 * where it is and what it plays. A member that already leads stays as it is.
 */
export function switchSquadLeader(world: World, member: Entity, unit: number): void {
  const follower = member.tryGetComponent(SquadFollowerComponent);
  if (!follower) return;
  const previous = world.getEntityById(follower.leader);
  const squad = previous?.tryGetComponent(SquadComponent);
  if (!previous || !squad) {
    throw new Error(`[squad] ${member.id} follows ${follower.leader}, which leads no squad`);
  }
  const roles = (entity: Entity) => {
    const found = entity.tryGetComponent(SquadMemberComponent)?.roles;
    if (!found) throw new Error(`[squad] ${entity.id} is not a squad member`);
    return found;
  };
  const [lead, demoted] = [roles(member), roles(previous)];
  const { setting } = squad;

  for (const other of world.getEntitiesWithComponents([SquadFollowerComponent])) {
    const component = other.getComponent<SquadFollowerComponent>(
      SquadFollowerComponent.componentName,
    );
    if (other !== member && component.leader === previous.id) component.leader = member.id;
  }
  member.removeComponent(SquadFollowerComponent.componentName);
  member.addComponent(world.createComponent(PlayerControlComponent, {}));
  setRole(world, member, lead.lead);
  leadSquad(world, member, setting, unit);

  previous.removeComponent(SquadComponent.componentName);
  previous.removeComponent(PlayerControlComponent.componentName);
  previous.addComponent(
    world.createComponent(SquadFollowerComponent, { leader: member.id, speeds: demoted.speeds }),
  );
  setRole(world, previous, demoted.follow);
}

// A new role starts from a blank intent: nothing the last one asked (a press, a direction)
// carries over to whoever drives the character now
function setRole(world: World, entity: Entity, tuning: MovementTuning): void {
  entity.getComponent<CharacterMovementComponent>(CharacterMovementComponent.componentName).tuning =
    tuning;
  entity.removeComponent(MoveIntentComponent.componentName);
  entity.addComponent(world.createComponent(MoveIntentComponent, {}));
}

/**
 * Takes the entity off the player's keys (or its squad, led or followed) and gives it back
 * what it played before.
 */
export function releaseCharacterControl(entity: Entity, previous: ControlledPlayback): void {
  // Before the components its states changed go: what the states did is undone on them
  unloadCombatStates(entity);
  for (const component of CONTROL_COMPONENTS) entity.removeComponent(component.componentName);
  Object.assign(
    entity.getComponent<AnimGraphComponent>(AnimGraphComponent.componentName),
    previous,
  );
}
