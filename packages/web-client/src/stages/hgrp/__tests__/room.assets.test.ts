import { InstanceRenderComponent } from '@ecs/components/rendering/InstanceRenderComponent';
import { LightSource3DComponent } from '@ecs/components/rendering/LightSource3DComponent';
import type { World } from '@ecs/core/ecs/World';
import { bloomSettings } from '@renderer/webGPU/renderer/passes/BloomPass';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
// The page shell: the canvas sizes itself to the body, which an unstyled page lets grow with it
import '../../../boot.css';
import { bootApp } from '../../../app/boot';
import { floorSettings } from '../../backdrop';
import { createHGRPStage, HGRP_CAMERA, hgrpRendererExtensions } from '..';
import { endHGRPCutscene, hgrpCutscenes, openHGRPCutscene } from '../cutscene';
import { hgrpEnvironment } from '../environment';
import { currentLook } from '../lookPresets';
import { hgrpScenery, openingHGRPScenery, selectHGRPScenery } from '../scenery';

// A room with lights of its own, as the stage's set and as a cutscene's
const manifest = await fetch(import.meta.env.VITE_HGRP_MANIFEST).then(
  (response) => (response.ok ? response.json() : undefined),
  () => undefined,
);
const present = ['_scenes/gacharoom/scene.json', '_cutscenes/gacha_pelica/cutscene.json'].every(
  (file) => file in (manifest?.files ?? {}),
);

const frames = async (count: number) => {
  for (let k = 0; k < count; k++) await new Promise(requestAnimationFrame);
};

describe.skipIf(!present)('a room', () => {
  let world: World;
  const errors: unknown[][] = [];

  const lit = () =>
    [...world.getEntitiesWithComponents([LightSource3DComponent])].filter((entity) => {
      const light = entity.tryGetComponent(LightSource3DComponent)!;
      return light.lightsScenery && light.enabled;
    }).length;
  const sets = () =>
    [...world.getEntitiesWithComponents([InstanceRenderComponent])]
      .filter((entity) => entity.tryGetComponent(InstanceRenderComponent)!.visible)
      .map((entity) => entity.getLabel())
      .filter((label) => /^(scenery:|cutscene set )/.test(label));
  // What a room or a cutscene in one may not leave changed
  const stage = () => ({
    look: currentLook(),
    floor: { ...floorSettings },
    sky: { ...hgrpEnvironment },
    scenery: { ...hgrpScenery.getState() },
    sets: sets(),
    lit: lit(),
  });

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
    await frames(60);
    errors.length = 0;
  });

  afterAll(() => vi.restoreAllMocks());

  it('has a light set for each star rating, and leaves the stage as it was', async () => {
    // The stage opens on a set of its own, which is what has to come back
    const opening = openingHGRPScenery();
    const before = stage();
    expect(before.scenery.selected).toBe(opening);
    const counts: Record<string, number> = {};
    await selectHGRPScenery(world, 'scene:gacharoom');
    expect(hgrpScenery.getState()).toMatchObject({ variant: '6', variants: ['6', '5', '4'] });
    for (const variant of ['6', '5', '4']) {
      await selectHGRPScenery(world, 'scene:gacharoom', variant);
      await frames(10);
      counts[variant] = lit();
      expect(sets()).toEqual([`scenery:scene:gacharoom@${variant}`]);
      expect(bloomSettings.intensity).toBe(0.5);
    }
    expect(counts).toEqual({ 6: 12, 5: 11, 4: 11 });
    await selectHGRPScenery(world, opening);
    await frames(5);
    expect(stage()).toEqual(before);
    expect(errors).toEqual([]);
  });

  it.each(['none', 'scene:gacharoom'] as const)(
    'is put up by a cutscene over the stage with set %s, which is back after',
    async (id) => {
      await selectHGRPScenery(world, id, id === 'none' ? undefined : '6');
      await frames(5);
      const before = stage();
      await openHGRPCutscene(world, 'gacha_pelica', { holdAt: 4 });
      await frames(20);
      expect(hgrpCutscenes.getState().error).toBe('');
      expect(hgrpCutscenes.getState().shown?.missing).not.toContain('gacharoom');
      expect(sets()).toEqual(['cutscene set gacharoom']);
      expect(lit()).toBe(11);
      expect(floorSettings.mode).toBe('hidden');
      endHGRPCutscene(world);
      await frames(5);
      expect(stage()).toEqual(before);
      expect(errors).toEqual([]);
    },
  );
});
