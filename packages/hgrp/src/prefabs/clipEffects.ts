import { ParameterToggleComponent } from '@ecs/components/rendering/ParameterToggleComponent';
import {
  ClipEffectsComponent,
  type ClipEffectState,
} from '@ecs/components/rendering/ClipEffectsComponent';
import {
  ENTITY_ROOT_HELPER,
  EntityRenderVfxComponent,
} from '@ecs/components/rendering/EntityRenderVfxComponent';
import { World } from '@ecs/core/ecs/World';
import { clipEffectsCaughtUp } from '@ecs/systems/rendering/particles/settled';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { nodePaths } from '@animation/rig';
import { ENTITY_VFX_RENDERER_NORMAL } from '@renderer/assets/vfx/entityTypes';
import type { VfxEffect } from '@renderer/assets/vfx/types';
import { afterPresentedFrames } from '@renderer/frame/presented';

import { hgrpPlayingNow } from './animator';
import type { HGRPContent } from '../content';
import type { HGRPVfxDisplayConfig, HGRPVfxTriggers } from '../formats/vfxTriggers';
import { type HGRPCharacter, hgrpCharacterModel } from './character';

// The effects a character's clips bring (`<actor>/vfx.json`, hgrp-cook vfx): its
// triggers become the character entity's ClipEffectsComponent, which ClipEffectSystem plays
// whenever a clip starts, and the effects a clip names are loaded when the clip is attached
// (loadHGRPCharacter, ensureHGRPClip) — every clip is attached before it can play, so its
// effects are there from its first frame.
//
// Of the states that share a clip (laevat's overview_to_weapon from the equip page or from the
// overview), the effects of the state the character's Animator plays it as fire
// (animator.ts chooseHGRPClipState, or an exit-time transition entering it); the effects
// of every state are loaded with the clip, so a change swaps them in at once.

// Frames the ready signal waits at most for the effects to catch up with their clips
const CATCH_UP_FRAMES = 120;

function triggersOf(
  content: HGRPContent,
  character: HGRPCharacter,
): Promise<HGRPVfxTriggers | undefined> {
  const { vfxPath } = character.source;
  if (!vfxPath) return Promise.resolve(undefined);
  return content.assets
    .json<HGRPVfxTriggers>(vfxPath, 2, 'hgrp-cook vfx --triggers-only')
    .catch((error: unknown) => {
      console.warn(`[hgrp] ${character.label}: no effects`, error);
      return undefined;
    });
}

function clipEffectsOf(character: HGRPCharacter): ClipEffectsComponent | undefined {
  const entity = character.entity;
  return entity?.tryGetComponent(ClipEffectsComponent);
}

/**
 * Gives the character's entity its clip effects: each clip's triggers with their nodes
 * resolved on the loaded model. A trigger on a node the model lacks is dropped with a warning.
 *
 * It also gives the entity the EntityRenderHelpers the triggers' effects play their entity
 * render VFX on, on the clip clock: the character's own, on its root, and one on each mount's
 * root (CharUIModelMono loads every deco item and static weapon as a prefab of its own, each
 * with its helper beside its Animator), each owning its prefab's renderers. A trigger hung on
 * its Animator's own object (no mount point) follows that helper. The character's renderers carry
 * their renderer types, the parts an effect's renderer mask selects.
 */
export async function attachHGRPClipEffects(
  world: World,
  content: HGRPContent,
  character: HGRPCharacter,
  model: GLTFModel,
): Promise<void> {
  const entity = character.entity;
  const triggers = await triggersOf(content, character);
  if (!entity || !triggers || !model.nodes || !model.roots) return;
  const paths = nodePaths(model.nodes, model.roots);
  const nodeOf = (path: string) => (path === '' ? model.roots![0] : paths.get(path));
  const instanceHelpers: number[] = [];
  for (const mount of character.mounts) {
    const root = paths.get(mount.path);
    if (root !== undefined)
      for (const instance of mount.instances) instanceHelpers[instance] = root;
  }
  const byClip = new Map<string, ClipEffectState[]>();
  for (const [clip, states] of Object.entries(triggers.byClip)) {
    if (states.length === 0) continue;
    byClip.set(
      clip,
      states.map(({ state, effects }) => ({
        name: state,
        triggers: effects.flatMap((trigger) => {
          const node = nodeOf(trigger.node);
          if (node === undefined) {
            console.warn(
              `[hgrp] ${character.label}: effect ${trigger.effect} mounts on missing node ${trigger.node}`,
            );
            return [];
          }
          return [
            {
              effect: trigger.effect,
              node,
              local: Float32Array.from(trigger.socket),
              // Animator triggers carry no offset (AnimatorBehaviourPlayEffect passes zero)
              follow: {
                rotation: trigger.followRotation,
                scale: trigger.followScale,
                offset: [0, 0, 0],
              },
              stationary: trigger.stationary,
              animatorScale: trigger.animatorScale,
              finishOnExit: trigger.finishWhenExit,
              finishOnTransition: trigger.finishWhenTransition,
              rendererHelper:
                trigger.mountPoint !== null
                  ? undefined
                  : trigger.node === ''
                    ? ENTITY_ROOT_HELPER
                    : node,
            },
          ];
        }),
      })),
    );
  }
  entity.addComponent(world.createComponent(ClipEffectsComponent, { byClip }));
  const vfx = world.createComponent(EntityRenderVfxComponent, {
    clock: { kind: 'clip', host: entity.id },
  }) as EntityRenderVfxComponent;
  vfx.instanceHelpers = Array.from(instanceHelpers, (helper) => helper ?? ENTITY_ROOT_HELPER);
  const typeOfNode = new Map<number, number>();
  for (const [path, type] of Object.entries(triggers.rendererTypes ?? {})) {
    const node = paths.get(path);
    if (node === undefined) {
      console.warn(`[hgrp] ${character.label}: renderer type of missing node ${path}`);
      continue;
    }
    typeOfNode.set(node, type);
  }
  vfx.rendererTypes = model.instances.map(
    (instance) => typeOfNode.get(instance.node) ?? ENTITY_VFX_RENDERER_NORMAL,
  );
  entity.addComponent(vfx);
}

/**
 * Loads the effects `clipName` brings on `character` into its clip effects. Never rejects: an
 * effect that fails to load is logged and left out, the clip plays without it.
 */
export function prepareHGRPClipEffects(
  content: HGRPContent,
  character: HGRPCharacter,
  clipName: string,
): Promise<void> {
  const clips = clipEffectsOf(character);
  const states = clips?.statesOf(clipName) ?? [];
  if (!clips || states.length === 0) return Promise.resolve();
  const { effects } = content;
  const names = [
    ...new Set(states.flatMap((state) => state.triggers.map((trigger) => trigger.effect))),
  ].filter((name) => !clips.effects.has(name));
  // Effects whose triggers follow a helper play their entity render VFX there
  const onHelper = new Set(
    states.flatMap((state) =>
      state.triggers.flatMap((trigger) =>
        trigger.rendererHelper !== undefined ? [trigger.effect] : [],
      ),
    ),
  );
  const ofPerformance = new Set(
    states.flatMap((state) =>
      state.triggers.flatMap((trigger) => (trigger.span ? [trigger.effect] : [])),
    ),
  );
  const host = character.entity?.tryGetComponent(EntityRenderVfxComponent);
  const load = Promise.all(
    names.map((name) =>
      effects
        .load(name, character.label)
        .then(async (loaded) => {
          if (!loaded) return;
          const { effect, resources, materials } = loaded;
          if (host && onHelper.has(name))
            await loadRendererVfx(content, character, host, effect.entityVfx);
          if (ofPerformance.has(name) && heldByCamera(effect)) return;
          clips.effects.set(name, { effect, resources });
          for (const line of materials.undrawnMeshRenderers) {
            console.log(`[hgrp] effect ${name}: mesh renderer ${line}; not drawn`);
          }
        })
        .catch((error: unknown) => {
          console.error(`[hgrp] ${character.label}: effect ${name} failed to load`, error);
        }),
    ),
  ).then(() => undefined);
  return effects.track(load);
}

// Whether a performance's effect is carried by its camera, whose track then moves the effect's first
// node: without the camera it has no place by the character
const heldByCamera = ({ animations = [] }: VfxEffect) =>
  animations.some(({ tracks }) => tracks.some(({ node }) => node === 0));

// Registered before the effect that plays them is added, so they show from its first frame
export async function loadRendererVfx(
  content: HGRPContent,
  character: HGRPCharacter,
  host: EntityRenderVfxComponent,
  names: readonly string[],
): Promise<void> {
  const { effects } = content;
  await Promise.all(
    names
      .filter((name) => !host.effects.has(name))
      .map((name) =>
        effects
          .loadEntity(name, character.label)
          .then((loaded) => loaded && host.register(loaded.asset))
          .catch((error: unknown) => {
            console.error(`[hgrp] ${character.label}: entity effect ${name} failed to load`, error);
          }),
      ),
  );
}

/**
 * Has the character's clip effects be what `content.effects` now gives: the ones held go, and
 * those of every clip attached load again, to spawn where the playing clip has them.
 */
export async function reloadHGRPClipEffects(
  content: HGRPContent,
  character: HGRPCharacter,
): Promise<void> {
  clipEffectsOf(character)?.effects.clear();
  restartHGRPClipEffects(character);
  const clips = hgrpCharacterModel(character)?.animations ?? [];
  await Promise.all(clips.map(({ name }) => prepareHGRPClipEffects(content, character, name)));
}

/** The effects the character's display config plays (vfx.json), undefined without one. */
export async function hgrpVfxDisplayConfig(
  content: HGRPContent,
  character: HGRPCharacter,
): Promise<HGRPVfxDisplayConfig | undefined> {
  return (await triggersOf(content, character))?.displayConfig;
}

/** The name of the clip the character's playing state plays, '' before it has one. */
export function hgrpPlayingClip(character: HGRPCharacter): string {
  return hgrpPlayingNow(character)?.clip.name ?? '';
}

/**
 * Drops every effect the character carries; the next frame spawns its playing clip's effects
 * afresh, with nothing left over from a clip before, and settles its weapon on the clip's start.
 */
export function restartHGRPClipEffects(character: HGRPCharacter): void {
  const clips = clipEffectsOf(character);
  if (clips) clips.restart = true;
  for (const entity of character.weapon?.entities ?? []) {
    entity.tryGetComponent(ParameterToggleComponent)?.timeline.restart();
  }
}

/**
 * Resolves once the effect loads in flight have landed and every effect has been simulated to
 * its clip's playhead (a far seek catches up over a few frames), so a picture taken after it
 * shows the effects the paused clip holds.
 */
export async function hgrpEffectsSettled(
  world: World,
  content: HGRPContent,
  waitFrames: (count: number) => Promise<void> = afterPresentedFrames,
): Promise<void> {
  await content.effects.settled();
  for (let frame = 0; frame < CATCH_UP_FRAMES && !clipEffectsCaughtUp(world); frame++) {
    await waitFrames(1);
  }
}
