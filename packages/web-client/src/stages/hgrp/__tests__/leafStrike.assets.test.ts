import { CharacterMovementComponent } from '@ecs/components/movement/CharacterMovementComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { Input3DComponent } from '@ecs/components/interaction/Input3DComponent';
import { RigidPropsComponent } from '@ecs/components/physics/RigidPropsComponent';
import type { World } from '@ecs/core/ecs/World';
import { describe, expect, it } from 'vitest';
// The page shell: the canvas sizes itself to the body, which an unstyled page lets grow with it
import '../../../boot.css';
import { bootApp } from '../../../app/boot';
import { createHGRPStage, HGRP_CAMERA, hgrpRendererExtensions } from '..';
import { setHGRPAir } from '../air';
import { hgrpStage, setHGRPCharacterVisible } from '../characters';
import { enterHGRPControl, exitHGRPControl, hgrpBodyTypes, hgrpNeedsBodyType } from '../control';
import { setHGRPLeafFall } from '../leafFall';
import { hgrpWeather } from '../weather';

// A character's normal attacks into the leaves heaped at its feet, at the simple level of physics
// and at the simulated one: at either the blade and the body reach the leaves and move them. The
// two levels are different physics — the simple one lifts what is struck by a set speed, the
// simulated one hits it as a collision along the blade's way — so their counts are not held to
// each other. What the attacks throw up is counted as the most leaves moving at once
// (RigidPropsComponent.stats).
const manifest = await fetch(import.meta.env.VITE_HGRP_MANIFEST).then(
  (response) => (response.ok ? response.json() : undefined),
  () => undefined,
);
// HGRP_CHARACTERS=pelica runs it with that character's attacks
const label = import.meta.env.HGRP_CHARACTERS?.split(',').find(Boolean) ?? 'laevat';
const present = Object.keys(manifest?.files ?? {}).some((file) =>
  file.endsWith(`${label}/preset.json`),
);

const ATTACKS = 4;
// Seconds: an attack's swing, and the leaves settling between rounds
const SWING = 0.7;
const SETTLE = 4;
// Runs of each level: one run's count varies by about a quarter with where each leaf landed
const ROUNDS = 2;

const wait = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

describe.skipIf(!present)('leaves under a character attacks', () => {
  it('moves leaves at either level of physics', async () => {
    const game = await bootApp({
      stage: (world) => createHGRPStage(world, () => undefined),
      camera: HGRP_CAMERA,
      coordinate: false,
      targetIndicator: false,
      cameraShortcuts: false,
      rendererExtensions: hgrpRendererExtensions(),
    });
    const world: World = game.getWorld();
    await window.hgrp!.ready;
    for (const character of hgrpStage.characters) {
      if (character.visible) await setHGRPCharacterVisible(world, character, false);
    }
    const character = hgrpStage.characters.find((one) => one.label === label)!;
    await setHGRPCharacterVisible(world, character, true);
    const bodyType = hgrpNeedsBodyType(character) ? hgrpBodyTypes(character)[0] : undefined;
    await enterHGRPControl(world, character, bodyType);
    // A heap at the character's feet
    hgrpWeather(world)!.leavesFalling = true;
    setHGRPLeafFall(world, 'radius', 2);
    setHGRPLeafFall(world, 'rate', 300);
    await wait(10);
    setHGRPLeafFall(world, 'rate', 0);
    const field = world
      .getEntitiesWithComponents([RigidPropsComponent])[0]
      .getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
    const input = world
      .getEntitiesWithComponents([Input3DComponent])[0]
      .getComponent<Input3DComponent>(Input3DComponent.componentName);
    const entity = character.entity!;
    const transform = entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName);
    const movement = entity.getComponent<CharacterMovementComponent>(
      CharacterMovementComponent.componentName,
    );
    const home = [...transform.position];
    const moved = async (simulated: boolean) => {
      setHGRPAir(world, 'airMomentum', simulated);
      // Back over the heap: an attack's lunge carries the character off it
      if (movement.ground) movement.ground = [home[0], movement.ground[1], home[2]];
      transform.setPosition([home[0], transform.position[1], home[2]]);
      await wait(SETTLE);
      let most = 0;
      for (let attack = 0; attack < ATTACKS; attack++) {
        input.addPress('click');
        for (let t = 0; t < SWING; t += 0.02) {
          await wait(0.02);
          const stats = field.stats!;
          most = Math.max(most, stats.moving + stats.flying + stats.clustered);
        }
      }
      return most;
    };
    const simple: number[] = [];
    const simulated: number[] = [];
    for (let round = 0; round < ROUNDS; round++) {
      simple.push(await moved(false));
      simulated.push(await moved(true));
    }
    exitHGRPControl(world);
    for (const count of [...simple, ...simulated]) expect(count).toBeGreaterThan(0);
  });
});
