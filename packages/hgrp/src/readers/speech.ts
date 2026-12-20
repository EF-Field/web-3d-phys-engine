import type { Vowel } from '@animation/facial/lipSync';
import { HGRP_LIPS, type HGRPEmotionLibrary } from '../formats/emotions';

/**
 * The rig's ctrl of each vowel, in the phoneme family `emotion` (the one the face rests in)
 * speaks in. The library's `phonemes_<family>_<vowel>` poses wrap them one each, but three of
 * them name the wrong ctrl or none (happy e / o, sad e).
 */
export function hgrpVowelCtrls(
  library: HGRPEmotionLibrary,
  emotion: string | undefined,
): Record<Vowel, string> {
  const family = HGRP_LIPS[library.emotions[emotion ?? '']?.lips ?? 1] ?? HGRP_LIPS[1];
  const ctrl = (vowel: Vowel) => `mouth_${vowel}_${family}_ctrl`;
  return { a: ctrl('a'), i: ctrl('i'), u: ctrl('u'), e: ctrl('e'), o: ctrl('o') };
}
