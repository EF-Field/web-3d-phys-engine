import { mat4, vec3 } from 'gl-matrix';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import { CutsceneComponent } from '@ecs/components/cutscene/CutsceneComponent';
import { AnimGraphComponent } from '@ecs/components/rendering/AnimGraphComponent';
import { ClipEffectsComponent } from '@ecs/components/rendering/ClipEffectsComponent';
import { ParticleEffectComponent } from '@ecs/components/rendering/ParticleEffectComponent';
import { ParticleRenderComponent } from '@ecs/components/rendering/ParticleRenderComponent';
import { ParameterVisibilityComponent } from '@ecs/components/rendering/ParameterVisibilityComponent';
import { ActiveCameraTag } from '@ecs/components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '@ecs/components/rendering/camera/Camera3DComponent';
import { SkeletonComponent } from '@ecs/components/rendering/SkeletonComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { endCutscene, playCutscene } from '@ecs/entities/cutscene';
import { hgrpCharacterModel } from '@hgrp/prefabs/character';
import { loadHGRPCutscene, readHGRPCutscenes } from '@hgrp/prefabs/cutscene';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
// The page shell: the canvas sizes itself to the body, which an unstyled page lets grow with it
import '../../../boot.css';
import { bootApp } from '../../../app/boot';
import { createHGRPStage, HGRP_CAMERA, hgrpRendererExtensions } from '..';
import { hgrpContent, hgrpStage, setHGRPCharacterVisible } from '../characters';

// Every cutscene of the local set loaded and played on the stage, at a few times of each: what it
// names is all there, it has the view and the actor in it, and nothing is logged as an error
const manifest = await fetch(import.meta.env.VITE_HGRP_MANIFEST).then(
  (response) => (response.ok ? response.json() : undefined),
  () => undefined,
);
const only = import.meta.env.HGRP_CHARACTERS?.split(',').filter(Boolean) ?? [];
const present = '_cutscenes/index.json' in (manifest?.files ?? {});

const frames = async (count: number) => {
  for (let k = 0; k < count; k++) await new Promise(requestAnimationFrame);
};

describe.skipIf(!present)('the local cutscenes', () => {
  let world: World;
  const errors: unknown[][] = [];

  beforeAll(async () => {
    vi.spyOn(console, 'error').mockImplementation((...args) => void errors.push(args));
    const game = await bootApp({
      stage: (world, workers) => createHGRPStage(world, () => undefined, workers),
      camera: HGRP_CAMERA,
      coordinate: false,
      targetIndicator: false,
      cameraShortcuts: false,
      rendererExtensions: hgrpRendererExtensions(),
    });
    world = game.getWorld();
    await window.hgrp!.ready;
    for (const character of hgrpStage.characters) {
      if (character.visible) await setHGRPCharacterVisible(world, character, false);
    }
    errors.length = 0;
  });

  afterAll(() => vi.restoreAllMocks());

  it('play as clips of the character too, with the props and effects and without the weapon', async () => {
    const failures: Record<string, string[]> = {};
    for (const { kind, actors } of await readHGRPCutscenes(hgrpContent().assets)) {
      if (kind !== 'gacha' || (only.length > 0 && !only.includes(actors[0]))) continue;
      const character = hgrpStage.characters.find(({ label }) => label === actors[0])!;
      const fail = (what: string) => (failures[actors[0]] ??= []).push(what);
      errors.length = 0;
      const clip = character.source.clips.find(
        ({ folder, browse }) => folder === actors[0] && browse.group === 'gacha',
      )!;
      await window.hgrp!.apply({ characters: [actors[0]], clip: clip.name, time: 1 });
      await frames(3);
      const entity = character.entity!;
      const playing = entity.tryGetComponent(AnimGraphComponent)?.current?.clip;
      if (playing?.name !== clip.name) fail(`plays ${playing?.name}`);
      if (!playing?.tags?.has('cutscene')) fail('not as the performance has it');
      const effects = entity.tryGetComponent(ClipEffectsComponent)?.statesOf(clip.name) ?? [];
      if (!effects.some(({ triggers }) => triggers.length > 0)) fail('no effects');
      for (const weapon of character.weapon?.entities ?? []) {
        if (weapon.tryGetComponent(MeshRenderComponent)?.visible) fail('its weapon is shown');
      }
      for (const error of errors) fail(error.map(String).join(' '));
      await setHGRPCharacterVisible(world, character, false);
    }
    expect(failures).toEqual({});
  });

  it('load and play with their actors in the picture', async () => {
    const failures: Record<string, string[]> = {};
    const shown: string[] = [];
    for (const { id, kind, actors } of await readHGRPCutscenes(hgrpContent().assets)) {
      // A story has several actors and its own test (storyCutscenes.assets.test.ts)
      if (kind === 'story') continue;
      if (only.length > 0 && !actors.some((actor) => only.includes(actor))) continue;
      const fail = (what: string) => (failures[id] ??= []).push(what);
      errors.length = 0;
      const character = hgrpStage.characters.find(({ label }) => label === actors[0])!;
      await setHGRPCharacterVisible(world, character, true);
      const scene = await loadHGRPCutscene(world, hgrpContent(), id, {
        character: async (asset) => (asset === character.label ? character : undefined),
      });
      for (const what of scene.missing) fail(`missing ${what}`);
      const playing = playCutscene(world, { ...scene, playing: false });
      const entity = character.entity!;
      const head = hgrpCharacterModel(character)!.nodes!.findIndex(
        ({ name }) => name === character.headJoint,
      );
      const clock = playing.getComponent<CutsceneComponent>(CutsceneComponent.componentName);
      for (const share of [0.6, 0.75, 1]) {
        clock.seek(scene.cutscene.duration * share);
        await frames(3);
        if (!entity.tryGetComponent(MeshRenderComponent)?.visible) fail(`${share}: not shown`);
        const view = cameraView(world);
        const at = vec3.create();
        const model = mat4.create();
        entity.tryGetComponent(Transform3DComponent)!.getWorldMatrix(model);
        const { worldMatrices } = entity.tryGetComponent(SkeletonComponent)!;
        mat4.multiply(model, model, worldMatrices!.subarray(head * 16, head * 16 + 16));
        vec3.transformMat4(at, mat4.getTranslation(at, model), view.matrix);
        const half = -at[2] * Math.tan((view.fov * Math.PI) / 360);
        if (!(at[2] < 0) || Math.abs(at[1]) > half || Math.abs(at[0]) > half * (16 / 9)) {
          fail(`${share}: the head at ${[...at].map((v) => v.toFixed(2))} of the view`);
        }
      }
      // Every effect draws something within its time
      const idle = new Map(
        scene.cutscene.actors.flatMap(({ id: actor, kind }) => {
          const effect = scene.cast.get(actor)?.tryGetComponent(ParticleEffectComponent);
          return kind === 'effect' && effect ? [[actor, effect] as const] : [];
        }),
      );
      const effects = idle.size;
      for (let t = 0; t < scene.cutscene.duration && idle.size > 0; t += 0.2) {
        clock.seek(t);
        await frames(2);
        for (const [actor, effect] of idle)
          if (draws(world, scene.cast, actor, effect)) idle.delete(actor);
      }
      const props = entity.tryGetComponent(ParameterVisibilityComponent)?.shown ?? [];
      const weapon = (character.weapon?.entities ?? []).map(
        (held) => held.tryGetComponent(MeshRenderComponent)?.visible,
      );
      if (weapon.some(Boolean)) fail('its weapon is shown');
      shown.push(
        `${id}: props ${props.filter(Boolean).length}/${props.length}, weapon ${weapon}, ${effects} effects${[...idle.keys()].map((actor) => `\n  draws nothing: ${actor}`).join('')}`,
      );
      endCutscene(world, playing);
      scene.release();
      await frames(2);
      for (const args of errors) fail(args.map(String).join(' '));
      await setHGRPCharacterVisible(world, character, false);
    }
    console.log(shown.join('\n'));
    expect(failures).toEqual({});
  });
});

function draws(
  world: World,
  cast: ReadonlyMap<string, Entity>,
  actor: string,
  effect: ParticleEffectComponent,
): boolean {
  const render = cast.get(actor)!.tryGetComponent(ParticleRenderComponent);
  if (!render?.visible) return false;
  return (
    render.batches.length > 0 ||
    !!effect.effect.lights?.length ||
    !!effect.effect.screenEffects?.length ||
    (effect.meshes?.entities ?? []).some(
      (id) => world.getEntityById(id)?.tryGetComponent(MeshRenderComponent)?.visible,
    )
  );
}

function cameraView(world: World): { matrix: mat4; fov: number } {
  const [entity] = world.getEntitiesWithComponents([
    Camera3DComponent,
    Transform3DComponent,
    ActiveCameraTag,
  ]);
  const camera = entity.getComponent<Camera3DComponent>(Camera3DComponent.componentName);
  const from = entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName);
  const matrix = mat4.lookAt(mat4.create(), from.getPosition(), camera.getTarget(), camera.up);
  return { matrix, fov: camera.fov };
}
