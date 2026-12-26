import type { World } from '@ecs/core/ecs/World';
import { applyHGRPEffects, removeHGRPSkillEffects } from '@hgrp/prefabs/effects';
import { hgrpStage } from './characters';
import { loadHGRPPlayedSkillEffects } from './control';

// One change at a time: two at once would each spawn the effects a character carries
let applying: Promise<void> = Promise.resolve();

/**
 * Switches the effects (of clips, weapons, skills and cutscenes) on or off, on the characters
 * loaded and on every one loaded later. Off, none of their files is read. A cutscene already
 * loaded keeps what it was loaded with.
 */
export function setHGRPEffects(world: World, on: boolean): void {
  if (hgrpStage.effects === on) return;
  hgrpStage.effects = on;
  const { content } = hgrpStage;
  // Before the set is open there is nothing loaded; opening it reads hgrpStage.effects
  if (!content) return;
  content.effects.enabled = on;
  applying = applying.then(async () => {
    if (!content.effects.enabled) removeHGRPSkillEffects(world);
    await Promise.all(
      hgrpStage.characters.map(async (character) => {
        try {
          await character.loading;
          if (!character.entity) return;
          await applyHGRPEffects(world, content, character);
          await loadHGRPPlayedSkillEffects(character);
        } catch (error) {
          console.error(`[hgrp] ${character.label}: effects not switched`, error);
        }
      }),
    );
  });
}
