import type { World } from '@ecs/core/ecs/World';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
// The page shell: the canvas sizes itself to the body, which an unstyled page lets grow with it
import '../../../boot.css';
import { bootApp } from '../../../app/boot';
import { createHGRPStage, HGRP_CAMERA, hgrpRendererExtensions } from '..';
import { hgrpStage, setHGRPCharacterVisible } from '../characters';
import {
  canControlHGRPCharacter,
  enterHGRPControl,
  exitHGRPControl,
  hgrpBodyTypes,
  hgrpNeedsBodyType,
} from '../control';

// Every character of the local asset set loaded as the stage loads it, then taken under control
// alone: control mode loads the clips its locomotion and skills play and every effect its skills
// show, and compiles their pipelines, so a character that gets through has every file it reads
// published, parseable and drawable. What the stage only logs (an effect that fails to load, a
// battle file it cannot read) counts as a failure.
const manifest = await fetch(import.meta.env.VITE_HGRP_MANIFEST).then(
  (response) => (response.ok ? response.json() : undefined),
  () => undefined,
);
// HGRP_CHARACTERS=laevat,pelica narrows a run to those character folders
const only = import.meta.env.HGRP_CHARACTERS?.split(',').filter(Boolean) ?? [];
const present = Object.keys(manifest?.files ?? {}).some((file) => file.endsWith('/preset.json'));

describe.skipIf(!present)('the local HGRP asset set', () => {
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

  it('loads every character and takes each under control', async () => {
    const failures: Record<string, string[]> = {};
    const characters = hgrpStage.characters.filter(
      (character) => only.length === 0 || only.includes(character.label),
    );
    for (const character of characters) {
      const fail = (what: unknown) =>
        (failures[character.label] ??= []).push(
          what instanceof Error ? what.message : String(what),
        );
      errors.length = 0;
      try {
        await setHGRPCharacterVisible(world, character, true);
        if (canControlHGRPCharacter(character)) {
          const bodyType = hgrpNeedsBodyType(character) ? hgrpBodyTypes(character)[0] : undefined;
          await enterHGRPControl(world, character, bodyType);
          exitHGRPControl(world);
        }
      } catch (error) {
        fail(error);
      }
      await setHGRPCharacterVisible(world, character, false).catch(fail);
      for (const args of errors) fail(args.map(messageOf).join(' '));
    }
    expect(failures).toEqual({});
  });
});

// What a console.error argument says: an Error's message, a lost device's reason and message
function messageOf(value: unknown): string {
  if (value instanceof Error) return value.message;
  if (typeof GPUDeviceLostInfo !== 'undefined' && value instanceof GPUDeviceLostInfo) {
    return `${value.reason}: ${value.message}`;
  }
  return String(value);
}
