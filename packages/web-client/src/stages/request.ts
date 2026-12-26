// What a character stage shows, as a URL query or a `window.stage.apply()` argument: the
// vocabulary every character stage answers to, so one client (scripts/shot.mjs) drives them all.
// A stage adds what is its own (hgrp/sceneRequest.ts). Every field is optional; an absent field
// leaves that part of the stage as it is.
//
//   char=pelica,laevat     characters on stage, by folder
//   wear=<item>[,<item>]   all that they wear from their wardrobes, by item id; wear=none is what
//                          they wear without it
//   clip=3 | clip=<name>   a clip by its index among the character's own, or by name
//   t=1.25                 animation time in seconds; the playback pauses there
//   part=left-foot|...     a part of the body (bodyPart.ts), framed where the pose has it, from the
//                          angle `view` names (the front without one)
//   view=front|...|face    a camera preset (ui/camera/views.ts), landed without a transition
//   cam=az,el,dist[,x,y,z] an explicit orbit pose, degrees and world units; overrides part and view
//   lift=0.1               the floor drawn this far below the characters, in world units, so that it
//                          covers nothing of their soles
//   clock=3.0 | clock=live the shader clock frozen at this many seconds (time-driven effects),
//                          or running again
//   ui=0                   every overlay hidden

export interface StageCameraPose {
  // Degrees
  azimuth: number;
  elevation: number;
  // World units
  distance: number;
  target?: [number, number, number];
}

export interface StageRequest {
  characters?: string[];
  wear?: string[] | 'none';
  clip?: number | string;
  time?: number;
  part?: string;
  view?: string;
  camera?: StageCameraPose;
  lift?: number;
  clock?: number | 'live';
  ui?: boolean;
}

export function numberParam(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`not a number: "${raw}"`);
  return value;
}

export function flagParam(raw: string | null): boolean | undefined {
  if (raw === null) return undefined;
  return raw === '1' || raw === 'true';
}

/** A list's entry by index, or a name. */
export function indexOrNameParam(raw: string | null): number | string | undefined {
  if (raw === null) return undefined;
  return /^\d+$/.test(raw) ? Number(raw) : raw;
}

function cameraPose(raw: string | null): StageCameraPose | undefined {
  if (raw === null) return undefined;
  const values = raw.split(',').map((part) => numberParam(part));
  if ((values.length !== 3 && values.length !== 6) || values.some((value) => value === undefined)) {
    throw new Error(`cam must be az,el,dist or az,el,dist,x,y,z: "${raw}"`);
  }
  const [azimuth, elevation, distance, x, y, z] = values as number[];
  return {
    azimuth,
    elevation,
    distance,
    target: values.length === 6 ? [x, y, z] : undefined,
  };
}

function names(raw: string | null): string[] | undefined {
  return raw
    ?.split(',')
    .map((name) => name.trim())
    .filter(Boolean);
}

/** The shared fields of the request a query string makes. Throws on a malformed value. */
export function parseStageRequest(params: URLSearchParams): StageRequest {
  return {
    characters: names(params.get('char')),
    wear: params.get('wear') === 'none' ? 'none' : names(params.get('wear')),
    clip: indexOrNameParam(params.get('clip')),
    time: numberParam(params.get('t')),
    part: params.get('part') ?? undefined,
    view: params.get('view') ?? undefined,
    camera: cameraPose(params.get('cam')),
    lift: numberParam(params.get('lift')),
    clock: params.get('clock') === 'live' ? 'live' : numberParam(params.get('clock')),
    ui: flagParam(params.get('ui')),
  };
}

/** `request` without its absent fields. */
export function definedFields<T extends object>(request: T): T {
  return Object.fromEntries(
    Object.entries(request).filter(([, value]) => value !== undefined),
  ) as T;
}

/** `value`, if `valid` has it; throws with what there is otherwise. */
export function oneOf<T extends string>(kind: string, value: string, valid: readonly T[]): T {
  if (!(valid as readonly string[]).includes(value)) {
    throw new Error(`unknown ${kind} "${value}"; one of: ${valid.join(', ')}`);
  }
  return value as T;
}
