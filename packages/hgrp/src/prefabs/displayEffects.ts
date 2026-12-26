import { EntityRenderVfxComponent } from '@ecs/components/rendering/EntityRenderVfxComponent';
import { ParameterToggleComponent } from '@ecs/components/rendering/ParameterToggleComponent';
import type { SocketFollow } from '@ecs/components/rendering/SocketComponent';
import { Entity } from '@ecs/core/ecs/Entity';
import { World } from '@ecs/core/ecs/World';
import { addEffectEntity } from '@ecs/systems/animation/effectEntity';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { nodePaths } from '@animation/rig';

import type { HGRPContent } from '../content';
import type { HGRPVfxDisplayConfig, VfxDisplayEffect } from '../formats/vfxTriggers';
import type { HGRPCharacter } from './character';
import { hgrpVfxDisplayConfig } from './clipEffects';
import type { LoadedVfxEffect } from '../assets/vfxLibrary';

// The particle effects a character's display config plays outside its Animator
// (CharUIModelMono): the weapon change effects, fired when a weapon is put in its hands, and the
// max-potential effects, kept on while max potential is unlocked. Both are wall-clock effects in
// the client; here they run on a free clock, which the automation's frozen shader clock holds.

interface PlacedDisplayEffect {
  effect: string;
  node: number;
  local: Float32Array;
  follow: SocketFollow;
}

/** The display config's effects resolved on a character's model, and those playing now. */
export interface HGRPCharacterDisplayEffects {
  config: HGRPVfxDisplayConfig;
  weaponChange: PlacedDisplayEffect[];
  potential: PlacedDisplayEffect[];
  // Entities playing now
  changing: string[];
  potentialEntities: string[];
}

function place(
  character: HGRPCharacter,
  model: GLTFModel,
  entries: readonly VfxDisplayEffect[],
): PlacedDisplayEffect[] {
  const paths = nodePaths(model.nodes!, model.roots!);
  return entries.flatMap((entry) => {
    const node = entry.node === '' ? model.roots![0] : paths.get(entry.node);
    if (node === undefined) {
      console.warn(
        `[hgrp] ${character.label}: effect ${entry.effect} mounts on missing node ${entry.node}`,
      );
      return [];
    }
    return [
      {
        effect: entry.effect,
        node,
        local: Float32Array.from(entry.socket),
        follow: { rotation: entry.followRotation, scale: entry.followScale, offset: entry.offset },
      },
    ];
  });
}

/** The display config's effects resolved on the character's loaded model. */
export async function attachHGRPDisplayEffects(
  world: World,
  content: HGRPContent,
  character: HGRPCharacter,
  model: GLTFModel,
): Promise<void> {
  const config = await hgrpVfxDisplayConfig(content, character);
  if (!config || !model.nodes || !model.roots) return;
  character.displayEffects = {
    config,
    weaponChange: place(character, model, config.weaponChange),
    potential: place(character, model, config.potential),
    changing: [],
    potentialEntities: [],
  };
  if (character.maxPotential) await setHGRPPotentialEffects(world, content, character, true);
  await attachHGRPWeaponVfx(world, content, character);
}

async function spawn(
  world: World,
  content: HGRPContent,
  character: HGRPCharacter,
  placed: readonly PlacedDisplayEffect[],
  oneShot: boolean,
): Promise<string[]> {
  const host = character.entity;
  if (!host) return [];
  const loaded = await Promise.all(
    placed.map((entry) =>
      content.effects.load(entry.effect, character.label).catch((error: unknown) => {
        console.error(`[hgrp] ${character.label}: effect ${entry.effect} failed to load`, error);
        return undefined;
      }),
    ),
  );
  return placed.flatMap((entry, index) => {
    const effect = loaded[index];
    if (!effect) return [];
    return [
      addEffectEntity(world, {
        label: `${character.label}/${entry.effect}`,
        socket: { host: host.id, node: entry.node, local: entry.local, follow: entry.follow },
        visibilityParent: host.id,
        effect: {
          effect: effect.effect,
          resources: effect.resources,
          clock: { kind: 'free' },
          removeWhenFinished: oneShot,
        },
      }),
    ];
  });
}

function remove(world: World, ids: readonly string[]): void {
  for (const id of ids) {
    const entity = world.getEntityById(id);
    if (entity) world.removeEntity(entity);
  }
}

/**
 * CharUIModelMono.PlayWeaponChangeEffect: the previous change effects go, the display config's
 * weapon change effects play once.
 */
export async function playHGRPWeaponChangeEffects(
  world: World,
  content: HGRPContent,
  character: HGRPCharacter,
): Promise<void> {
  const effects = character.displayEffects;
  if (!effects) return;
  remove(world, effects.changing);
  effects.changing = [];
  effects.changing = await spawn(world, content, character, effects.weaponChange, true);
}

/** LoadPotentialEffects / UnloadPotentialEffects: the max-potential effects on or off. */
export async function setHGRPPotentialEffects(
  world: World,
  content: HGRPContent,
  character: HGRPCharacter,
  on: boolean,
): Promise<void> {
  const effects = character.displayEffects;
  if (!effects) return;
  remove(world, effects.potentialEntities);
  effects.potentialEntities = [];
  if (on)
    effects.potentialEntities = await spawn(world, content, character, effects.potential, false);
}

/** Every effect the character's display config can play: its weapon change and potential ones. */
export async function hgrpDisplayEffects(
  content: HGRPContent,
  character: HGRPCharacter,
): Promise<LoadedVfxEffect[]> {
  const effects = character.displayEffects;
  if (!effects) return [];
  const loaded = await Promise.all(
    [...effects.weaponChange, ...effects.potential].map((entry) =>
      content.effects.load(entry.effect, character.label).catch(() => undefined),
    ),
  );
  return loaded.filter((effect) => effect !== undefined);
}

/** Whether the character's display config has max-potential effects. */
export function hgrpHasPotentialEffects(character: HGRPCharacter): boolean {
  return (character.displayEffects?.potential.length ?? 0) > 0;
}

/**
 * The weapon appear / disappear entity render VFX registered on the character's weapon
 * entities (the weapon's own EntityRenderHelper in the client), played on its transitions by
 * ParameterToggleSystem on the toggle's clock; call again for new weapon entities, or once
 * effects are switched on or off. With them off the weapon appears and goes at once.
 */
export async function attachHGRPWeaponVfx(
  world: World,
  content: HGRPContent,
  character: HGRPCharacter,
): Promise<void> {
  const config = character.displayEffects?.config;
  const slot = character.weapon;
  if (!config || !slot) return;
  const on = content.effects.enabled;
  const names = [...config.weaponAppear.effects, ...config.weaponDisappear.effects];
  const loaded = await Promise.all(
    names.map((name) =>
      content.effects.loadEntity(name, character.label).catch((error: unknown) => {
        console.error(`[hgrp] ${character.label}: entity effect ${name} failed to load`, error);
        return undefined;
      }),
    ),
  );
  for (const entity of slot.entities) {
    let vfx = entityVfxOf(entity);
    if (!vfx) {
      vfx = world.createComponent(EntityRenderVfxComponent, {
        clock: { kind: 'free', paused: true },
      }) as EntityRenderVfxComponent;
      entity.addComponent(vfx);
    }
    if (!on) vfx.clear();
    for (const effect of loaded) if (effect) vfx.register(effect.asset);
    const toggle = entity.tryGetComponent(ParameterToggleComponent);
    if (toggle) {
      toggle.appear = on ? config.weaponAppear.effects : [];
      toggle.disappear = on ? config.weaponDisappear.effects : [];
      toggle.disappearDuration = on ? config.weaponDisappear.duration : 0;
    }
  }
}

function entityVfxOf(entity: Entity): EntityRenderVfxComponent | undefined {
  return entity.tryGetComponent(EntityRenderVfxComponent);
}
