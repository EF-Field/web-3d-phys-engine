import type { FacialRegion, FacialRig } from '@animation/facial/facial';
import type { Vowel } from '@animation/facial/lipSync';
import type { MmdFaceTable } from '@animation/mmd/face';
import type { HGRPEmotionLibrary, HGRPFacialPose } from '../formats/emotions';
import { hgrpVowelCtrls } from './speech';

/** The two parts a motion file's expressions split into: the mouth's, and the rest of the face. */
export type HGRPMmdFacePart = 'face' | 'lip';

const EYES: readonly FacialRegion[] = ['eyeL', 'eyeR'];
const BROWS: readonly FacialRegion[] = ['browL', 'browR'];
const MOUTH: readonly FacialRegion[] = ['mouth'];

/**
 * What an MMD expression is on the HGRP face: a part of one of the game's own faces, so an
 * expression looks the way the game draws it —
 * - `emotion`: an emotion's pose, in `regions` only (笑い is happyl's eyes)
 * - `phoneme`: the vowel's ctrl of the phoneme family the character's resting emotion speaks in
 * - `blink`: the blink animation at its most closed, in `regions`
 * - `ctrls`: ctrls by name, where no face of the game is the expression (a brow raised alone)
 * Sides are the character's own, as in both naming schemes (ウィンク closes the left eye).
 */
type Drive =
  | { emotion: string; regions: readonly FacialRegion[] }
  | { phoneme: Vowel }
  | { blink: readonly FacialRegion[] }
  | { ctrls: HGRPFacialPose };

const LIP: Readonly<Record<string, Drive>> = {
  あ: { phoneme: 'a' },
  い: { phoneme: 'i' },
  う: { phoneme: 'u' },
  え: { phoneme: 'e' },
  お: { phoneme: 'o' },
  ワ: { emotion: 'laugha', regions: MOUTH },
  ん: { ctrls: { mouth_bizui_a_M_ctrl: 1 } },
  にやり: { emotion: 'happys', regions: MOUTH },
  にやり２: { emotion: 'happym', regions: MOUTH },
  口横狭め: { ctrls: { mouth_scale_d_M_ctrl: 1 } },
  ω: { emotion: 'happysquinta', regions: MOUTH },
  てへぺろ: { emotion: 'tsunderea', regions: MOUTH },
};

const FACE: Readonly<Record<string, Drive>> = {
  まばたき: { blink: EYES },
  ウィンク: { blink: ['eyeL'] },
  ウィンク右: { blink: ['eyeR'] },
  笑い: { emotion: 'happyl', regions: EYES },
  ウィンク２: { emotion: 'happyl', regions: ['eyeL'] },
  ｳｨﾝｸ２右: { emotion: 'happyl', regions: ['eyeR'] },
  なごみ: { emotion: 'relaxa', regions: EYES },
  びっくり: { emotion: 'surprisedla', regions: EYES },
  じと目: { emotion: 'disdaina', regions: EYES },
  怒り目: { emotion: 'angrym', regions: EYES },
  真面目: { emotion: 'seriousa', regions: BROWS },
  困る: { emotion: 'worrieda', regions: BROWS },
  困る左: { emotion: 'worrieda', regions: ['browL'] },
  困る右: { emotion: 'worrieda', regions: ['browR'] },
  にこり: { emotion: 'happym', regions: BROWS },
  怒り: { emotion: 'angrym', regions: BROWS },
  怒り左: { emotion: 'angrym', regions: ['browL'] },
  怒り右: { emotion: 'angrym', regions: ['browR'] },
  上: { ctrls: { brow_offset_u_L_ctrl: 1, brow_offset_u_R_ctrl: 1 } },
  上左: { ctrls: { brow_offset_u_L_ctrl: 1 } },
  上右: { ctrls: { brow_offset_u_R_ctrl: 1 } },
  下: { ctrls: { brow_offset_d_L_ctrl: 1, brow_offset_d_R_ctrl: 1 } },
  下左: { ctrls: { brow_offset_d_L_ctrl: 1 } },
  下右: { ctrls: { brow_offset_d_R_ctrl: 1 } },
};

const DRIVES: Readonly<Record<HGRPMmdFacePart, Readonly<Record<string, Drive>>>> = {
  face: FACE,
  lip: LIP,
};

// The blink at its most closed: the frame its strongest curve peaks, every curve's value there
function blinkPeak(library: HGRPEmotionLibrary, anim: string): HGRPFacialPose {
  const curves = Object.entries(library.anims[anim]?.curves ?? {});
  if (curves.length === 0) return {};
  const strongest = curves
    .map(([, values]) => values)
    .reduce((a, b) => (Math.max(...b) > Math.max(...a) ? b : a));
  const peak = strongest.indexOf(Math.max(...strongest));
  return Object.fromEntries(curves.map(([ctrl, values]) => [ctrl, values[peak]]));
}

// The drive as ctrl weights on `rig`: ctrls outside the drive's regions left out
function resolve(
  drive: Drive,
  library: HGRPEmotionLibrary,
  rig: FacialRig,
  vowels: Readonly<Record<Vowel, string>>,
  blink: string,
): HGRPFacialPose {
  const within = (pose: HGRPFacialPose, regions: readonly FacialRegion[]) =>
    Object.fromEntries(
      Object.entries(pose).filter(([ctrl]) => {
        const c = rig.ctrlIndex.get(ctrl);
        return c !== undefined && regions.includes(rig.ctrlRegion[c]);
      }),
    );
  if ('emotion' in drive) {
    const emotion = library.emotions[drive.emotion];
    if (!emotion) throw new Error(`[hgrp] no emotion ${drive.emotion} in the library`);
    return within(emotion.pose, drive.regions);
  }
  if ('phoneme' in drive) return { [vowels[drive.phoneme]]: 1 };
  if ('blink' in drive) return within(blinkPeak(library, blink), drive.blink);
  return drive.ctrls;
}

/**
 * The part's MMD expressions as ctrl weights on `rig`, the mouth speaking in the phoneme family
 * of `resting` (the emotion the face rests in).
 */
export function hgrpMmdFaceTable(
  library: HGRPEmotionLibrary,
  rig: FacialRig,
  resting: string | undefined,
  part: HGRPMmdFacePart,
): MmdFaceTable {
  const emotion = library.emotions[resting ?? ''];
  const vowels = hgrpVowelCtrls(library, resting);
  const blink = emotion?.blink?.anim ?? library.emotions.idlea?.blink?.anim ?? '';
  return new Map(
    Object.entries(DRIVES[part]).map(([name, drive]) => [
      name,
      Object.entries(resolve(drive, library, rig, vowels, blink)).map(([ctrl, weight]) => ({
        ctrl,
        weight,
      })),
    ]),
  );
}

/** The parts of a motion file's expressions the rig can play: the mouth's, the rest of the face's. */
export function hgrpMmdFaceParts(morphs: Iterable<string>): HGRPMmdFacePart[] {
  const names = [...morphs];
  return (['face', 'lip'] as const).filter((part) => names.some((name) => name in DRIVES[part]));
}
