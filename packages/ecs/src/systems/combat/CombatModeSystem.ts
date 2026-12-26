import { JUMP_PARAM, KEY_CAST_PARAMS, SKILL_KEYS } from '@animation/locomotion/graph';
import { CombatStatesComponent } from '../../components/combat/CombatStatesComponent';
import { SkillCastComponent } from '../../components/combat/SkillCastComponent';
import { SkillSlotsComponent } from '../../components/combat/SkillSlotsComponent';
import { MoveIntentComponent } from '../../components/movement/MoveIntentComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';
import { signalCombat } from './combatStates';

/**
 * Tells each character's graph what its keys cast: each key's skill as the key changes and modes
 * on leave it (KEY_CAST_PARAMS; CombatStatesSystem opened them on the last frame's cast), before the
 * graph takes this frame's asks. A key whose skill has nothing to play is a signal: asked within
 * a window of the cast under way that listens for it, the graph jumps along that cast's
 * timeline (JUMP_PARAM), and the hooks on the signal run (signalCombat); the ask is taken either
 * way. A character in a mode with its own
 * locomotion does not jump.
 */
export class CombatModeSystem extends System {
  constructor() {
    super('CombatModeSystem', SystemPriorities.COMBAT_MODE, 'render');
  }

  update(): void {
    for (const entity of this.world.getEntitiesWithComponents([SkillSlotsComponent])) {
      const slots = entity.getComponent<SkillSlotsComponent>(SkillSlotsComponent.componentName);
      const states = entity.tryGetComponent(CombatStatesComponent);
      const cast = entity.tryGetComponent(SkillCastComponent);
      const skill = cast?.acting;

      const graph = entity.tryGetComponent(AnimGraphComponent)?.graph;
      if (!graph) continue;
      if (slots.jumpAsked && graph.state !== slots.jumpState) slots.jumpAsked = 0;
      const intent = entity.tryGetComponent(MoveIntentComponent);
      const grounded = states
        ?.on('mode')
        .some((state) => states.modes.get(state.id)?.locomotion !== undefined);
      if (grounded && intent) intent.jump = false;
      for (const key of SKILL_KEYS) {
        const keySkill = slots.skillFor(key);
        const index = keySkill === undefined ? -1 : (slots.keys[key] ?? []).indexOf(keySkill);
        graph.set(KEY_CAST_PARAMS[key], index);
        if (index >= 0 || !intent?.[key]) continue;
        intent[key] = false;
        const jump =
          skill === undefined
            ? undefined
            : slots.signals
                .get(skill)
                ?.find(
                  (s) => s.on === keySkill && s.start <= cast!.elapsed && cast!.elapsed < s.end,
                );
        if (jump) {
          slots.jumpAsked = jump.jump;
          slots.jumpState = graph.state;
        }
        if (keySkill !== undefined) signalCombat(this.world, entity, key, keySkill);
      }
      graph.set(JUMP_PARAM, slots.jumpAsked);
    }
  }
}
