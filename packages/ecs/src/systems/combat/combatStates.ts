import { AttackComboComponent } from '../../components/combat/AttackComboComponent';
import {
  type CombatAction,
  type CombatExitReason,
  type CombatLifetime,
  type CombatModeDef,
  type CombatState,
  type CombatStateKind,
  CombatStatesComponent,
} from '../../components/combat/CombatStatesComponent';
import { MediumForceSourceComponent } from '../../components/combat/MediumForceSourceComponent';
import { MotionSourceComponent } from '../../components/combat/MotionImpulsesComponent';
import { PropStrikesComponent } from '../../components/combat/PropStrikesComponent';
import { SkillCastComponent } from '../../components/combat/SkillCastComponent';
import { SkillSlotsComponent } from '../../components/combat/SkillSlotsComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { ModeModelsComponent } from '../../components/rendering/ModeModelsComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import type { Entity } from '../../core/ecs/Entity';
import type { World } from '../../core/ecs/World';

// The character a dispatch runs on
interface Combatant {
  world: World;
  entity: Entity;
  states: CombatStatesComponent;
}

/**
 * Moves a character's combat states on by `deltaTime`: states whose time is up exit, the cast
 * its SkillCastComponent reports enters (the one before exiting the way it ended), and the
 * markers the cast's timeline reached run, but not those it jumped over.
 */
export function stepCombatStates(world: World, entity: Entity, deltaTime: number): void {
  const states = entity.getComponent<CombatStatesComponent>(CombatStatesComponent.componentName);
  const at: Combatant = { world, entity, states };
  const cast = entity.tryGetComponent(SkillCastComponent);

  for (const state of [...states.states]) {
    if (!state.open) continue;
    if (state.paused > 0 || state.remaining === Infinity) continue;
    if ((state.remaining -= deltaTime) <= 0) {
      exit(at, state, 'expired');
    }
  }

  const on = states.cast;
  if (on && (cast?.skill === undefined || cast.cast !== on.cast)) {
    const ended = cast?.ended;
    exit(
      at,
      on,
      ended?.cast === on.cast && ended?.how === 'completed' ? 'completed' : 'interrupted',
    );
  }
  if (!cast || cast.skill === undefined) return;
  if (!states.cast) {
    states.cast = enter(at, 'cast', cast.skill, undefined, Infinity, cast.skill);
    states.cast.cast = cast.cast;
    states.cast.marker = 0;
  }
  const playing = states.cast;
  for (const state of states.states) {
    if (state.open && state.owner === playing && state.until !== undefined) {
      if (cast.elapsed >= state.until) exit(at, state, 'expired');
    }
  }
  const markers = states.markers.get(playing.id) ?? [];
  while (playing.open && playing.marker! < markers.length) {
    const hook = markers[playing.marker!];
    const time = hook.on.kind === 'marker' ? hook.on.at : 0;
    if (time > cast.elapsed) break;
    playing.marker!++;
    if (!cast.skipped(time)) run(at, hook.action, playing);
  }
}

/** Ends every combat state of the character, undoing what entering each did. */
export function unloadCombatStates(entity: Entity): void {
  entity.tryGetComponent(CombatStatesComponent)?.unload();
}

function enter(
  at: Combatant,
  kind: CombatStateKind,
  id: string,
  owner: CombatState | undefined,
  remaining: number,
  cause: string | undefined,
  effects: (state: CombatState) => void = () => {},
): CombatState {
  const state: CombatState = {
    kind,
    id,
    owner,
    children: [],
    undo: [],
    remaining,
    duration: remaining,
    paused: 0,
    cause,
    open: true,
  };
  at.states.states.push(state);
  owner?.children.push(state);
  effects(state);
  for (const hook of at.states.hooksOf('enter', state)) run(at, hook.action, state);
  return state;
}

// Ends `state`: the states it owns first, then what entering it did is undone, then its exit
// hooks run
function exit(at: Combatant, state: CombatState, reason: CombatExitReason): void {
  if (!state.open) return;
  state.open = false;
  for (const child of [...state.children].reverse()) exit(at, child, reason);
  for (const undo of [...state.undo].reverse()) undo(reason);
  at.states.states = at.states.states.filter((other) => other !== state);
  if (state.owner) state.owner.children = state.owner.children.filter((c) => c !== state);
  if (at.states.cast === state) at.states.cast = undefined;
  for (const hook of at.states.hooksOf('exit', state, reason)) run(at, hook.action, state);
}

// Runs `action` for an event of `source`. A state it opens for its owner's lifetime is owned by
// `source` — by `source`'s own owner when `source` is the one exiting.
function run(at: Combatant, action: CombatAction, source: CombatState): void {
  switch (action.kind) {
    case 'openMode': {
      const def = at.states.modes.get(action.mode);
      if (!def) throw new Error(`[combat] no mode ${action.mode}`);
      for (const other of at.states.on('mode')) {
        if (other.id === def.id || at.states.modes.get(other.id)?.layer === def.layer) {
          exit(at, other, 'interrupted');
        }
      }
      open(at, 'mode', def.id, action.lifetime, source, (state) => enterMode(at, def, state));
      return;
    }
    case 'closeMode':
      for (const state of at.states.on('mode', action.mode)) exit(at, state, 'released');
      return;
    case 'pauseMode':
      open(at, 'pause', action.mode, action.lifetime, source, (state) => {
        for (const mode of at.states.on('mode', action.mode)) {
          mode.paused++;
          state.undo.push(() => void mode.paused--);
        }
      });
      return;
    case 'changeKey': {
      const slots = at.entity.tryGetComponent(SkillSlotsComponent);
      if (!slots) return;
      const { key, skill, lifetime, revertTo } = action.change;
      if (lifetime.kind === 'permanent') {
        for (const state of at.states.on('key', key)) exit(at, state, 'released');
        slots.setBase(key, skill);
        return;
      }
      open(at, 'key', key, lifetime, source, (state) => {
        state.undo.push(slots.change(key, skill, revertTo));
      });
      return;
    }
    case 'strike': {
      const strikes = at.entity.tryGetComponent(PropStrikesComponent);
      if (!strikes) return;
      open(at, 'strike', action.effect.kind, action.lifetime, source, (state) => {
        const strike = { effect: action.effect, dealt: false };
        strikes.active.push(strike);
        state.undo.push(() => {
          strikes.active = strikes.active.filter((other) => other !== strike);
        });
      });
      return;
    }
    case 'impulse': {
      const motion = at.entity.tryGetComponent(MotionSourceComponent);
      if (!motion) return;
      open(at, 'impulse', action.effect.kind, action.lifetime, source, (state) => {
        const move = { effect: action.effect, dealt: false };
        motion.active.push(move);
        state.undo.push(() => {
          motion.active = motion.active.filter((other) => other !== move);
        });
      });
      return;
    }
    case 'force': {
      const forces = at.entity.tryGetComponent(MediumForceSourceComponent);
      if (!forces) return;
      open(at, 'force', action.effect.kind, action.lifetime, source, (state) => {
        const move = { effect: action.effect, dealt: false };
        forces.active.push(move);
        state.undo.push(() => {
          forces.active = forces.active.filter((other) => other !== move);
        });
      });
    }
  }
}

function open(
  at: Combatant,
  kind: CombatStateKind,
  id: string,
  lifetime: CombatLifetime,
  source: CombatState,
  effects: (state: CombatState) => void,
): void {
  const holder = source.open ? source : source.owner;
  const cause = source.cause;
  switch (lifetime.kind) {
    case 'seconds':
      enter(at, kind, id, undefined, lifetime.seconds, cause, effects);
      return;
    case 'endless':
      enter(at, kind, id, undefined, Infinity, cause, effects);
      return;
    case 'owner':
      enter(at, kind, id, holder, Infinity, cause, effects);
      return;
    case 'window':
      // Only a cast on has a timeline to reach the window's end on
      if (!source.open || source.kind !== 'cast') return;
      enter(at, kind, id, source, Infinity, cause, effects).until = lifetime.until;
  }
}

// What a mode does while it is on: the attack it starts the combo with, the keys it maps, its
// own locomotion and the model it draws the character with
function enterMode(at: Combatant, def: CombatModeDef, state: CombatState): void {
  const { entity, world } = at;
  const combo = entity.tryGetComponent(AttackComboComponent);
  const start = def.attack ? (combo?.segments.findIndex((s) => s.skill === def.attack) ?? -1) : -1;
  if (combo && start >= 0) {
    const lift = combo.starts.lay(start);
    const own = chainedFrom(combo, start);
    // The mode's attacks chain into one another only while it is on
    state.undo.push(() => {
      lift();
      if (own.has(combo.segment)) combo.cutChain();
    });
  }
  const slots = entity.tryGetComponent(SkillSlotsComponent);
  if (slots && def.keys) state.undo.push(slots.modeKeys.lay(def.keys));
  const graph = entity.tryGetComponent(AnimGraphComponent)?.graph;
  const locomotion = def.locomotion;
  if (graph && locomotion) {
    graph.set(locomotion, true);
    state.undo.push(() => graph.set(locomotion, false));
  }
  const looks = entity.tryGetComponent(ModeModelsComponent);
  const model = looks?.models.find((row) => row.mode === def.id);
  const render = model && world.getEntityById(model.entity)?.tryGetComponent(MeshRenderComponent);
  const body = entity.tryGetComponent(MeshRenderComponent);
  if (looks && render && body) {
    const draw = (replaced: boolean) => {
      render.visible = replaced;
      looks.replacing += replaced ? 1 : -1;
      for (const instance of looks.body) body.setInstanceVisible(instance, looks.replacing === 0);
    };
    draw(true);
    state.undo.push(() => draw(false));
  }
}

// The segments an attack begun at `start` chains through
function chainedFrom(combo: AttackComboComponent, start: number): Set<number> {
  const reached = new Set<number>();
  const visit = (index: number) => {
    if (reached.has(index) || !combo.segments[index]) return;
    reached.add(index);
    for (const chain of combo.segments[index].chains) visit(chain.next);
  };
  visit(start);
  return reached;
}
