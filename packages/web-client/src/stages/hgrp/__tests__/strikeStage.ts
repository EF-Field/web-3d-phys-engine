import { Input3DComponent, type Input3DPress } from '@ecs/components/interaction/Input3DComponent';
import { CharacterMovementComponent } from '@ecs/components/movement/CharacterMovementComponent';
import { RigidPropsComponent } from '@ecs/components/physics/RigidPropsComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import type { World } from '@ecs/core/ecs/World';
// The page shell: the canvas sizes itself to the body, which an unstyled page lets grow with it
import '../../../boot.css';
import { bootApp } from '../../../app/boot';
import { createHGRPStage, HGRP_CAMERA, hgrpRendererExtensions } from '..';
import { hgrpStage, setHGRPCharacterVisible } from '../characters';
import { enterHGRPControl, hgrpBodyTypes, hgrpNeedsBodyType } from '../control';
import { setHGRPLeafFall } from '../leafFall';
import { hgrpWeather } from '../weather';

// What the suites of a character striking leaves share: the stage with the character under
// control over a heap of them. HGRP_CHARACTERS=pelica runs them with that character's attacks
const manifest = await fetch(import.meta.env.VITE_HGRP_MANIFEST).then(
  (response) => (response.ok ? response.json() : undefined),
  () => undefined,
);
export const label = import.meta.env.HGRP_CHARACTERS?.split(',').find(Boolean) ?? 'laevat';

/** Whether the local set has the character. */
export const present = Object.keys(manifest?.files ?? {}).some((file) =>
  file.endsWith(`${label}/preset.json`),
);

// Leaves a second: the most the fall gives
const RATE = 300;
// Seconds: the last of the leaves landing
const LANDING = 4;

export const wait = (seconds: number) =>
  new Promise((resolve) => setTimeout(resolve, seconds * 1000));

/** The stage with the character under control, `leaves` fallen within `radius` m about its feet. */
export async function strikeStage({ leaves, radius }: { leaves: number; radius: number }) {
  const game = await bootApp({
    stage: (world, workers) => createHGRPStage(world, () => undefined, workers),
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
  hgrpWeather(world)!.leavesFalling = true;
  setHGRPLeafFall(world, 'capacity', leaves);
  setHGRPLeafFall(world, 'radius', radius);
  setHGRPLeafFall(world, 'rate', RATE);
  await wait(leaves / RATE);
  setHGRPLeafFall(world, 'rate', 0);
  await wait(LANDING);

  const entity = character.entity!;
  const transform = entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName);
  const movement = entity.getComponent<CharacterMovementComponent>(
    CharacterMovementComponent.componentName,
  );
  const input = world
    .getEntitiesWithComponents([Input3DComponent])[0]
    .getComponent<Input3DComponent>(Input3DComponent.componentName);
  const field = world
    .getEntitiesWithComponents([RigidPropsComponent])[0]
    .getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
  const at = [...transform.position];
  return {
    world,
    field,
    /** Puts the character back over the heap: an attack's lunge carries it off. */
    home(): void {
      if (movement.ground) movement.ground = [at[0], movement.ground[1], at[2]];
      transform.setPosition([at[0], transform.position[1], at[2]]);
    },
    /** Presses one of the character's keys. */
    press(action: Input3DPress): void {
      input.addPress(action);
    },
    /** Takes the character (dx, dz) m along the ground, evenly over `seconds`. */
    async walk(dx: number, dz: number, seconds: number): Promise<void> {
      const pace = 0.05;
      const share = (pace / seconds) * hgrpStage.globalScale;
      for (let t = 0; t < seconds; t += pace) {
        const [x, y, z] = transform.position;
        const to: [number, number, number] = [x + dx * share, y, z + dz * share];
        if (movement.ground) movement.ground = [to[0], movement.ground[1], to[2]];
        transform.setPosition(to);
        await wait(pace);
      }
    },
    /** One normal attack and the `swing` seconds after it: the most leaves moving at once. */
    async strike(swing: number): Promise<number> {
      let most = 0;
      input.addPress('click');
      for (let t = 0; t < swing; t += 0.02) {
        await wait(0.02);
        const stats = field.stats!;
        most = Math.max(most, stats.moving + stats.flying + stats.clustered);
      }
      return most;
    },
  };
}
