import type { SoundEventAction, SoundNode } from '@ecs/audio/events';
import { SoundBank } from '@ecs/audio/SoundBank';
import { ClipSoundsComponent } from '@ecs/components/audio/ClipSoundsComponent';
import { IdleTalkComponent, type IdleTalkProps } from '@ecs/components/audio/IdleTalkComponent';
import { SpeakerComponent, type SpeakerVoices } from '@ecs/components/audio/SpeakerComponent';
import type { World } from '@ecs/core/ecs/World';
import type { HGRPContent } from '../content';
import { HGRP_SOUNDS_SCHEMA, type HGRPSounds } from '../formats/sounds';
import { hgrpVowelCtrls } from '../readers/speech';
import type { HGRPCharacter } from './character';
import { hgrpEmotionName } from './emotion';

// The AnimationEvents that name a sound: a step, what the body wears, anything else
const SOUND_FUNCTIONS = ['OnCustomFootStep', 'PostAudioEventAdvance', 'PostAudioEvent'];

/** What a character sounds with: its sound events and their files, and what it says when. */
export interface HGRPCharacterSounds {
  bank: SoundBank;
  voices: SpeakerVoices | undefined;
  idle: IdleTalkProps | undefined;
  // Every file of it, and those of them heard past its skills
  files: ReadonlySet<string>;
  ambient: ReadonlySet<string>;
}

/** `character`'s sounds, read once per load of the character; every caller shares them. */
export function hgrpCharacterSounds(
  content: HGRPContent,
  character: HGRPCharacter,
): Promise<HGRPCharacterSounds | undefined> {
  return (character.sounds ??= loadHGRPSounds(content, character));
}

/**
 * Gives `character`'s entity its sounds and its voice: what its clips name is heard, what it is to
 * say something at is answered, its mouth with it, and left alone it speaks up.
 */
export async function attachHGRPSounds(
  world: World,
  content: HGRPContent,
  character: HGRPCharacter,
): Promise<void> {
  const { entity } = character;
  const [sounds, library] = await Promise.all([
    hgrpCharacterSounds(content, character),
    content.emotions().catch(() => undefined),
  ]);
  // It may have left the stage meanwhile
  if (!entity || !sounds || character.entity !== entity) return;
  const { bank, voices, idle, ambient } = sounds;
  entity.addComponent(
    world.createComponent(ClipSoundsComponent, { bank, functions: SOUND_FUNCTIONS }),
  );
  if (voices) {
    const mouth = library && (() => hgrpVowelCtrls(library, hgrpEmotionName(character)));
    entity.addComponent(world.createComponent(SpeakerComponent, { bank, voices, mouth }));
    if (idle) entity.addComponent(world.createComponent(IdleTalkComponent, idle));
  }
  await bank.load(ambient);
}

// Never rejects: a character without sounds, or whose sounds cannot be read, is silent
async function loadHGRPSounds(
  { assets }: HGRPContent,
  character: HGRPCharacter,
): Promise<HGRPCharacterSounds | undefined> {
  const path = character.source.soundsPath;
  if (!path) return undefined;
  try {
    const { events, voices, idle, ambient } = await assets.json<HGRPSounds>(
      path,
      HGRP_SOUNDS_SCHEMA,
      'hgrp-cook convert --battle-only',
    );
    const folder = path.slice(0, path.lastIndexOf('/'));
    const bank = new SoundBank(character.label, events, (file) =>
      assets.file(file.includes('/') ? file : `${folder}/audio/${file}`, character.label)?.read(),
    );
    return {
      bank,
      voices: voices ?? undefined,
      idle: idle ?? undefined,
      files: filesOf(Object.values(events)),
      ambient: filesOf(ambient.map((event) => events[event])),
    };
  } catch (error) {
    console.error(`[hgrp] ${character.label}: sounds failed to load`, error);
    return undefined;
  }
}

function filesOf(events: readonly (readonly SoundEventAction[])[]): Set<string> {
  const files = new Set<string>();
  for (const action of events.flat()) if (action.kind === 'play') collect(action.play, files);
  return files;
}

function collect(node: SoundNode, files: Set<string>): void {
  if (node.kind === 'sound') files.add(node.file);
  else if (node.kind === 'switch') {
    for (const { items } of node.cases) for (const item of items) collect(item, files);
  } else for (const item of node.items) collect(item, files);
}
