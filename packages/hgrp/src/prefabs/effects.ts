import { SkillEffectsComponent } from '@ecs/components/rendering/SkillEffectsComponent';
import type { World } from '@ecs/core/ecs/World';
import type { HGRPContent } from '../content';
import type { HGRPCharacter } from './character';
import { reloadHGRPClipEffects } from './clipEffects';
import { attachHGRPWeaponVfx, setHGRPPotentialEffects } from './displayEffects';
import { dropHGRPSkillEffects } from './skills';
import { removeHGRPWeaponEffects, spawnHGRPWeaponEffects } from './weaponEffects';

/**
 * Brings the effects of a loaded character in line with whether `content.effects` is enabled:
 * those of its clips, its weapon and its display config load and play, or leave the stage. Its
 * skills' are dropped either way; which skills to load them for is the caller's
 * (loadHGRPSkillEffects).
 */
export async function applyHGRPEffects(
  world: World,
  content: HGRPContent,
  character: HGRPCharacter,
): Promise<void> {
  const skills = await character.skills;
  if (skills) dropHGRPSkillEffects(skills);
  const slot = character.weapon;
  if (slot) removeHGRPWeaponEffects(world, slot);
  const weapon = content.weapons.find(({ id }) => id === slot?.id);
  await Promise.all([
    reloadHGRPClipEffects(content, character),
    setHGRPPotentialEffects(world, content, character, character.maxPotential),
    attachHGRPWeaponVfx(world, content, character),
    slot && weapon
      ? spawnHGRPWeaponEffects(
          world,
          content,
          character,
          weapon,
          slot.refined && weapon.refined !== undefined,
        )
      : undefined,
  ]);
}

/** Takes the effects casts have spawned off the stage, whoever cast them. */
export function removeHGRPSkillEffects(world: World): void {
  for (const host of world.getEntitiesWithComponents([SkillEffectsComponent])) {
    for (const { entity } of host.tryGetComponent(SkillEffectsComponent)?.spawned ?? []) {
      const effect = world.getEntityById(entity);
      if (effect) world.removeEntity(effect);
    }
  }
}
