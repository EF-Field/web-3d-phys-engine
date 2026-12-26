import type { WeatherPreview } from '@ecs/components/environment/WeatherComponent';
import {
  definedFields,
  flagParam,
  indexOrNameParam,
  numberParam,
  parseStageRequest,
  type StageRequest,
} from '../request';

// What the HGRP page shows, as a URL query or a `window.hgrp.apply()` argument: the vocabulary of
// every character stage (../request.ts: char, wear, clip, t, part, view, cam, lift, clock, ui)
// and what is this stage's own. Every field is optional; an absent field leaves that part of the
// stage as it is.
//
//   char=pelica,laevat     the first is focused
//   wear=<item>[,<item>]   item ids are azur_109002/outfit, each character taking the items its own
//                          wardrobe has (its own hair stays on where none is named);
//                          wear=none puts their own clothes back on
//   clip=3 | clip=<name>   the n-th own clip, or a clip of the pool by name (own first)
//   state=1 | state=<name> which of the Animator states sharing the clip its effects are
//                          those of: the n-th, or by path or dotted tail (Weapon.FromEquip)
//   t=1.25                 animation time in seconds; the playback pauses there
//   cutscene=<id>          a cutscene of the set plays, over whoever is on stage; with t, it holds
//                          that time
//   look=studio|...        a look preset (lookPresets.ts)
//   hdri=<id>              an environment HDRI (environment.ts)
//   scenery=<id>|none      a set the characters stand in (scenery.ts), or the bare floor
//   sceneryVariant=<id>    which state of it, of a set with several (a room's star rating)
//   page=overview|...      the Character Info page the light rigs are lit for
//   scale=4                the layout's global scale
//   refined=1              weapons in their max-refinement variant (at load)
//   weave=0                garments' bone chains left as authored, not woven into a net
//                          with virtual bones between them (at load)
//   maxpotential=1         max potential unlocked: the CharacterNPR_VFX layer and the
//                          potential effects on (at load)
//   weather=rain,wet[,soak,y[,snow]]  every character shown wet (the weather preview): rain
//                          and wetness in 0..1, optionally soaked by `soak` up to the world
//                          height `y` and snowed on by `snow` (0..1); weather=off shows each
//                          character's own state again
//   rain=60                it rains on the characters at this intensity (the data's 0..100
//                          scale; 0 stops it): they soak and dry over time
//   snow=60                it snows on them likewise: the snow builds up and melts
//   control=pelica[:type]  the character taken under control (with the body type of one
//                          without battle data), its squad the others on stage; control=none
//                          lets go

export interface HGRPControlRequest {
  character: string;
  bodyType?: string;
}

export interface HGRPSceneRequest extends StageRequest {
  state?: number | string;
  cutscene?: string;
  look?: string;
  hdri?: string;
  scenery?: string;
  sceneryVariant?: string;
  page?: string;
  scale?: number;
  refined?: boolean;
  weave?: boolean;
  maxPotential?: boolean;
  weather?: WeatherPreview | 'off';
  rain?: number;
  snow?: number;
  control?: HGRPControlRequest | 'none';
}

function weatherPreview(raw: string | null): WeatherPreview | 'off' | undefined {
  if (raw === null) return undefined;
  if (raw === 'off') return 'off';
  const values = raw.split(',').map((part) => numberParam(part));
  if (![2, 4, 5].includes(values.length) || values.some((value) => value === undefined)) {
    throw new Error(`weather must be rain,wet[,soak,y[,snow]] or off: "${raw}"`);
  }
  const [rain, wetGlobal, wet = 0, waterlineY = 0, snow = 0] = values as number[];
  return { rain, wetGlobal, wet, waterlineY, snow };
}

function controlRequest(raw: string | null): HGRPControlRequest | 'none' | undefined {
  if (raw === null) return undefined;
  if (raw === 'none') return 'none';
  const [character, bodyType] = raw.split(':');
  if (!character) throw new Error(`control must be name[:bodyType] or none: "${raw}"`);
  return bodyType ? { character, bodyType } : { character };
}

/** The request a query string makes. Throws on a malformed value. */
export function parseHGRPSceneRequest(search: string): HGRPSceneRequest {
  const params = new URLSearchParams(search);
  const text = (name: string) => params.get(name) ?? undefined;
  return definedFields<HGRPSceneRequest>({
    ...parseStageRequest(params),
    state: indexOrNameParam(params.get('state')),
    cutscene: text('cutscene'),
    look: text('look'),
    hdri: text('hdri'),
    scenery: text('scenery'),
    sceneryVariant: text('sceneryVariant'),
    page: text('page'),
    scale: numberParam(params.get('scale')),
    refined: flagParam(params.get('refined')),
    weave: flagParam(params.get('weave')),
    maxPotential: flagParam(params.get('maxpotential')),
    weather: weatherPreview(params.get('weather')),
    rain: numberParam(params.get('rain')),
    snow: numberParam(params.get('snow')),
    control: controlRequest(params.get('control')),
  });
}

let pageRequest: HGRPSceneRequest | undefined;

/**
 * The page URL's request, parsed once. A malformed URL yields an empty request here (the
 * automation reports the error); the load-time readers then fall back to their defaults.
 */
export function hgrpPageRequest(): HGRPSceneRequest {
  if (!pageRequest) {
    try {
      pageRequest = parseHGRPSceneRequest(window.location.search);
    } catch {
      pageRequest = {};
    }
  }
  return pageRequest;
}
