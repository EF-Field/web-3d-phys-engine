import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { ActiveCameraTag } from '@ecs/components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '@ecs/components/rendering/camera/Camera3DComponent';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import type { World } from '@ecs/core/ecs/World';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
// The page shell: the canvas sizes itself to the body, which an unstyled page lets grow with it
import '../../../boot.css';
import { bootApp } from '../../../app/boot';
import { createHGRPStage, HGRP_CAMERA, hgrpRendererExtensions } from '..';
import { hgrpContent, hgrpStage, setHGRPCharacterVisible } from '../characters';
import {
  endHGRPCutscene,
  hgrpCutscenes,
  hgrpCutsceneTime,
  openHGRPCutscene,
  setHGRPCutsceneSpeed,
} from '../cutscene';

// A cutscene taking the stage over from a character that stands on it, and giving it back
const manifest = await fetch(import.meta.env.VITE_HGRP_MANIFEST).then(
  (response) => (response.ok ? response.json() : undefined),
  () => undefined,
);
const present = ['gacha_pelica', 'gacha_chen', 'gacha_laevat', 'test_presentation'].every(
  (id) => `_cutscenes/${id}/cutscene.json` in (manifest?.files ?? {}),
);

const frames = async (count: number) => {
  for (let k = 0; k < count; k++) await new Promise(requestAnimationFrame);
};
const named = (label: string) =>
  hgrpStage.characters.find((character) => character.label === label)!;
const seen = (label: string) =>
  named(label).entity?.tryGetComponent(MeshRenderComponent)?.visible ?? false;

describe.skipIf(!present)('a cutscene on the stage', () => {
  let world: World;
  const errors: unknown[][] = [];

  // What a cutscene may not leave changed
  const stage = () => {
    const [camera] = world.getEntitiesWithComponents([Camera3DComponent, ActiveCameraTag]);
    const { fov, focus, cover } = camera.tryGetComponent(Camera3DComponent)!;
    const { position, scale } = named('laevat').entity!.tryGetComponent(Transform3DComponent)!;
    return {
      view: [...camera.tryGetComponent(Transform3DComponent)!.getPosition()].map(
        (v) => Math.round(v * 20) + 0,
      ),
      fov,
      focus,
      cover,
      position: [...position],
      scale: [...scale],
      loaded: hgrpStage.characters.filter(({ entity }) => entity).map(({ label }) => label),
      seen: seen('laevat'),
    };
  };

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
    await setHGRPCharacterVisible(world, named('laevat'), true);
    await frames(90);
    errors.length = 0;
  });

  afterAll(() => vi.restoreAllMocks());

  it('plays without the scene it is set in where that cannot be had', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { assets } = hgrpContent();
    const real = assets.json.bind(assets);
    const broken = vi
      .spyOn(assets, 'json')
      .mockImplementation((file: string, version, rerun) =>
        file.startsWith('_scenes/gacharoom/')
          ? Promise.reject(new Error('gone'))
          : real(file, version, rerun),
      );
    await openHGRPCutscene(world, 'gacha_chen');
    broken.mockRestore();
    warn.mockRestore();
    const { shown, error } = hgrpCutscenes.getState();
    expect(error).toBe('');
    expect(shown?.missing).toContain('gacharoom');
    const from = hgrpCutsceneTime();
    await frames(10);
    expect(hgrpCutsceneTime()).toBeGreaterThan(from);
    endHGRPCutscene(world);
    await frames(2);
    expect(errors).toEqual([]);
  });

  it('has it to itself, and leaves it as it was when skipped', async () => {
    const before = stage();
    await openHGRPCutscene(world, 'gacha_pelica', { holdAt: 4 });
    await frames(20);
    expect(hgrpCutscenes.getState().error).toBe('');
    expect(hgrpCutscenes.getState().shown?.missing).toEqual([]);
    expect(seen('pelica')).toBe(true);
    expect(seen('laevat')).toBe(false);
    expect(hgrpCutsceneTime()).toBe(4);
    endHGRPCutscene(world);
    await frames(5);
    expect(hgrpCutscenes.getState().shown).toBeUndefined();
    expect(stage()).toEqual(before);
  });

  it('goes round its loop until skipped, then gives back an actor who stood on the stage', async () => {
    const before = stage();
    await openHGRPCutscene(world, 'gacha_laevat');
    const { start, duration } = hgrpCutscenes.getState().shown!.cutscene.loop!;
    setHGRPCutsceneSpeed(4);
    let last = 0;
    let rounds = 0;
    await vi.waitFor(
      () => {
        const time = hgrpCutsceneTime();
        if (time < last) rounds++;
        last = time;
        expect(rounds).toBeGreaterThan(1);
      },
      { timeout: 30_000, interval: 20 },
    );
    expect(last).toBeGreaterThanOrEqual(start);
    expect(last).toBeLessThan(start + duration);
    endHGRPCutscene(world);
    await frames(5);
    expect(stage()).toEqual(before);
  });

  it('stays on its last frame at its end, and gives the stage back once closed', async () => {
    const before = stage();
    await openHGRPCutscene(world, 'test_presentation');
    setHGRPCutsceneSpeed(4);
    await vi.waitFor(() => expect(hgrpCutscenes.getState().shown?.playing).toBe(false), {
      timeout: 30_000,
    });
    expect(hgrpCutsceneTime()).toBe(hgrpCutscenes.getState().shown!.cutscene.duration);
    endHGRPCutscene(world);
    await frames(5);
    expect(stage()).toEqual(before);
  });

  it('is the last one asked for, and none once let go of while loading', async () => {
    const before = stage();
    const first = openHGRPCutscene(world, 'gacha_pelica', { holdAt: 1 });
    await openHGRPCutscene(world, 'gacha_chen', { holdAt: 1 });
    await first;
    expect(hgrpCutscenes.getState().shown?.row.id).toBe('gacha_chen');
    expect(named('pelica').entity).toBeUndefined();
    const last = openHGRPCutscene(world, 'gacha_pelica');
    endHGRPCutscene(world);
    await last;
    await frames(5);
    expect(hgrpCutscenes.getState().shown).toBeUndefined();
    expect(stage()).toEqual(before);
    expect(errors).toEqual([]);
  });
});
