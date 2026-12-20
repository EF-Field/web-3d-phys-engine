import { userEvent } from 'vitest/browser';
import { SoundEmitter } from '@ecs/audio/SoundPlayer';
import { SpeakerComponent } from '@ecs/components/audio/SpeakerComponent';
import { CharacterMovementComponent } from '@ecs/components/movement/CharacterMovementComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { paramDefaults } from '@renderer/params/schema';
import { mat4 } from 'gl-matrix';
import { describe, expect, it, vi } from 'vitest';
import { hgrpStage } from '../characters';
import { exitHGRPControl } from '../control';
import {
  addHGRPEnemy,
  ENEMY_PARAMS,
  hgrpDefaultEnemy,
  hgrpEnemyEntities,
  readHGRPEnemies,
} from '../enemies';
import { present, strikeStage, wait } from './strikeStage';

// A character's normal attacks on an enemy before it: it is heard swinging, saying something and
// hitting. What is heard is counted as the sources started, so a file that cannot be read or
// decoded fails it
describe.skipIf(!present)('the sounds of a character', () => {
  it('sounds its attacks, its lines and its hits', async () => {
    const { world, press } = await strikeStage({ leaves: 1, radius: 1 });
    await userEvent.click(document.body);
    const post = vi.spyOn(SoundEmitter.prototype, 'post');
    const start = vi.spyOn(AudioBufferSourceNode.prototype, 'start');
    const character = hgrpStage.characters.find(({ entity }) =>
      entity?.tryGetComponent(SpeakerComponent),
    )!;
    const feet = character.entity!.getComponent<Transform3DComponent>(
      Transform3DComponent.componentName,
    );
    await readHGRPEnemies();
    for (let attack = 0; attack < 8; attack++) {
      if (hgrpEnemyEntities().length === 0) {
        await addHGRPEnemy(world, hgrpDefaultEnemy()!, paramDefaults(ENEMY_PARAMS));
        await wait(1);
      }
      const [enemy] = hgrpEnemyEntities();
      const ahead = feet.getWorldMatrix(mat4.create());
      const x = ahead[12] + 1.2 * ahead[8];
      const z = ahead[14] + 1.2 * ahead[10];
      const walking = enemy?.tryGetComponent(CharacterMovementComponent);
      if (walking?.ground) walking.ground = [x, walking.ground[1], z];
      enemy
        ?.getComponent<Transform3DComponent>(Transform3DComponent.componentName)
        .setPosition([x, ahead[13], z]);
      press('click');
      await wait(0.8);
    }
    const heard = post.mock.calls.map(([{ event, late }]) => `${event} ${late.toFixed(3)}`);
    console.log(heard.join('\n'), '\nstarted', start.mock.calls.length);
    const spoke = post.mock.calls.some(([{ kind }]) => kind === 'voice');
    // Its steps, as the player has it run
    post.mockClear();
    await userEvent.keyboard('{w>}');
    await wait(2);
    await userEvent.keyboard('{/w}');
    const steps = post.mock.calls.filter(([{ event }]) => event.startsWith('player_fol_fs_'));
    console.log('steps', steps.map(([{ event }]) => event).join(' '));
    exitHGRPControl(world);
    expect(steps.length).toBeGreaterThan(2);
    expect(start.mock.calls.length).toBeGreaterThan(0);
    expect(spoke).toBe(true);
    expect(heard.some((event) => event.includes('_hit'))).toBe(true);
  });
});
