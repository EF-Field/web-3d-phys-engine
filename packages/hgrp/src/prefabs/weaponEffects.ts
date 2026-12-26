import { World } from '@ecs/core/ecs/World';
import { addEffectEntity } from '@ecs/systems/animation/effectEntity';
import { mat4 } from 'gl-matrix';
import type { HGRPWeaponEffectsFile } from '../formats/weapons';

import type { HGRPContent } from '../content';
import type { HGRPCharacter, HGRPWeaponSlot } from './character';
import type { HGRPWeaponSource } from '../assets/sources';

// The effects a weapon model carries in its own prefab (the ink of Endministrator's skin sword)
// and the ones its max-refinement variant adds (a claymore's glow, a sword's lightning): looping
// effects of the library, each fixed in the weapon model's space, drawn while the weapon is.
// They hang on the socket the weapon itself hangs on, at the weapon's frame times their own, so
// they need no node graph of the weapon (a rigid weapon's is flattened away). They have no
// trigger in the client — they are part of the weapon — so they run on a free clock from the
// moment the weapon is mounted, which the automation's frozen shader clock holds.

/** The slot's weapon effects leave the stage. */
export function removeHGRPWeaponEffects(world: World, slot: HGRPWeaponSlot): void {
  for (const id of slot.effects.flat()) {
    const entity = world.getEntityById(id);
    if (entity) world.removeEntity(entity);
  }
  slot.effects = [];
}

/**
 * The effects `weapon` carries, in the variant mounted, put on each socket of the character's
 * weapon slot. Call after the slot's weapon entities are made.
 */
export async function spawnHGRPWeaponEffects(
  world: World,
  content: HGRPContent,
  character: HGRPCharacter,
  weapon: HGRPWeaponSource,
  refined: boolean,
): Promise<void> {
  const slot = character.weapon;
  const host = character.entity;
  if (!slot || !host || !weapon.effectsPath || !content.effects.enabled) return;
  const entities = slot.entities;
  const file = await content.assets.json<HGRPWeaponEffectsFile>(
    weapon.effectsPath,
    1,
    'hgrp-cook convert',
  );
  const placements = refined ? file.refined : file.base;
  const loaded = await Promise.all(
    placements.map((placement) =>
      content.effects.load(placement.effect, `_weapons/${weapon.model}`).catch((error: unknown) => {
        console.error(`[hgrp] ${weapon.id}: effect ${placement.effect} failed to load`, error);
        return undefined;
      }),
    ),
  );
  // The weapon was swapped while the effects loaded: the newer mount spawns its own
  if (slot.entities !== entities) return;
  slot.effects = slot.sockets.map((socket, index) =>
    placements.flatMap((placement, at) => {
      const effect = loaded[at];
      if (!effect) return [];
      const local = new Float32Array(16);
      mat4.multiply(local, socket.local, placement.local);
      return [
        addEffectEntity(world, {
          label: `${entities[index].getLabel()}/${placement.effect}`,
          socket: { host: host.id, node: socket.node, local },
          visibilityParent: entities[index].id,
          effect: { effect: effect.effect, resources: effect.resources, clock: { kind: 'free' } },
        }),
      ];
    }),
  );
}
