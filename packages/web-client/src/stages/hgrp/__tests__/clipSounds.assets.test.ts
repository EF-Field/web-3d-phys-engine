import { userEvent } from 'vitest/browser';
import { SoundEmitter } from '@ecs/audio/SoundPlayer';
import { IdleTalkComponent } from '@ecs/components/audio/IdleTalkComponent';
import { SpeakerComponent } from '@ecs/components/audio/SpeakerComponent';
import { FacialComponent } from '@ecs/components/rendering/FacialComponent';
import { describe, expect, it, vi } from 'vitest';
import '../../../boot.css';
import { bootApp } from '../../../app/boot';
import { connectHGRPWorkbench, selectClipForCharacter } from '../../../ui/hgrp/store';
import { createHGRPStage, HGRP_CAMERA, hgrpRendererExtensions } from '..';
import { hgrpStage, setHGRPCharacterVisible } from '../characters';
import { label, present, wait } from './strikeStage';

// A character's clips played by hand, with nobody in control: each is to be heard as it is in a move
describe.skipIf(!present)('the sounds of a character’s clips', () => {
  it('sounds its steps, moves and lines, and has it speak up left alone', async () => {
    const game = await bootApp({
      stage: (world, workers) => createHGRPStage(world, connectHGRPWorkbench, workers),
      camera: HGRP_CAMERA,
      coordinate: false,
      targetIndicator: false,
      cameraShortcuts: false,
      rendererExtensions: hgrpRendererExtensions(),
    });
    const world = game.getWorld();
    await window.hgrp!.ready;
    const character = hgrpStage.characters.find((one) => one.label === label)!;
    await setHGRPCharacterVisible(world, character, true);
    await userEvent.click(document.body);
    const { entity } = character;
    await vi.waitFor(() => expect(entity!.tryGetComponent(SpeakerComponent)).toBeDefined());

    const post = vi.spyOn(SoundEmitter.prototype, 'post');
    const start = vi.spyOn(AudioBufferSourceNode.prototype, 'start');
    const play = async (part: string, seconds: number) => {
      const clip = character.source.clips.find(({ name }) =>
        name.toLowerCase().endsWith(`_${part}`),
      );
      if (!clip) return undefined;
      post.mockClear();
      start.mockClear();
      await selectClipForCharacter(character, clip.name);
      await wait(seconds);
      console.log(
        part,
        start.mock.calls.length,
        post.mock.calls.map(([{ event }]) => event),
      );
      return post.mock.calls.map(([{ event }]) => event);
    };
    for (const gait of ['walk_loop', 'run_loop', 'sprint_loop']) {
      const heard = await play(gait, 3);
      if (!heard) continue;
      expect(heard.filter((event) => event.startsWith('player_fol_fs_')).length).toBeGreaterThan(2);
      expect(start).toHaveBeenCalled();
    }
    // A line comes by its chance and not within its cooldown
    let spoke = false;
    for (let attack = 0; attack < 6 && !spoke; attack++) {
      const heard = await play('battle_attack_01', 3);
      spoke = heard!.some((event) => event.endsWith('_sv'));
    }
    expect(spoke).toBe(true);
    for (const n of [1, 2, 3]) await play(`ui_relax_sp_0${n}`, 6);

    // Left alone it speaks up, and its mouth with it
    await play('idle_loop', 1);
    const idle = entity!.tryGetComponent(IdleTalkComponent)!;
    idle.talk = { ...idle.talk, after: 1, chances: { alone: 1, talk: 0 } };
    post.mockClear();
    const face = entity!.tryGetComponent(FacialComponent)!;
    let open = 0;
    for (let i = 0; i < 60; i++) {
      await wait(0.1);
      if (face.speech) open = Math.max(open, face.lips.share);
    }
    const spoken = post.mock.calls.map(([{ event }]) => event);
    console.log('idle', spoken, 'mouth', open);
    expect(spoken.some((event) => event.includes('explore_idletalk'))).toBe(true);
    expect(open).toBeGreaterThan(0.3);
  }, 180_000);
});
