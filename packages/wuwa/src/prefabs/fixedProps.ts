import type { ClipSpan } from '@ecs/components/rendering/ClipVisibilityComponent';
import type { WuwaAttachment, WuwaFixedProp, WuwaPreset, WuwaPropPlay } from '../formats/preset';
import type { WuwaClipFile } from './clips';

/**
 * Everything a character carries: its attachments and its fixed props. A blueprint component is
 * in both lists under one id; the fixed prop's row, which also says when it shows, is the one
 * taken.
 */
export function wuwaCarried(preset: WuwaPreset): WuwaAttachment[] {
  const props = fixedPropsOf(preset);
  const fixed = new Set(props.map((prop) => prop.id));
  return [...(preset.attachments ?? []).filter((entry) => !fixed.has(entry.id)), ...props];
}

/**
 * The fixed props, an effect a clip spawns several times over as so many of them (`<id>#2`, …):
 * each spawn has a place, a time and an animation of its own, and several can be out at once.
 */
function fixedPropsOf(preset: WuwaPreset): WuwaFixedProp[] {
  return (preset.fixedProps ?? []).flatMap((prop) => {
    if (!prop.plays) return [prop];
    const spawns: WuwaPropPlay[][] = [];
    const seen = new Map<string, number>();
    for (const play of prop.plays) {
      const nth = seen.get(play.clip) ?? 0;
      seen.set(play.clip, nth + 1);
      (spawns[nth] ??= []).push(play);
    }
    if (spawns.length <= 1) return [prop];
    return spawns.map((plays, i) => ({
      ...prop,
      id: i === 0 ? prop.id : `${prop.id}#${i + 1}`,
      plays,
    }));
  });
}

/**
 * Whether an attachment is drawn while no clip says otherwise. What another of the character's
 * blueprints puts in a component (a fixed prop named `<component>:…`, the Rover's other elements)
 * is not on the character the preset is of.
 */
export function wuwaShownAtRest(attachment: WuwaAttachment): boolean {
  return attachment.shown && !attachment.id.includes(':');
}

/** Where in a character's clips each fixed prop shows, and where its equipped weapon hides. */
export interface WuwaClipProps {
  shownIn: ReadonlyMap<string, readonly ClipSpan[]>;
  weaponHiddenIn: readonly ClipSpan[];
}

/**
 * Which of a character's clips (the rows of its clips/index.json) bring out a fixed prop and put
 * its weapon away. A component's prop shows through each animation that uses it, matched by the UE
 * asset the clip was cooked from; an effect's through its `plays`. An animation with no clip cooked
 * is left out.
 */
export function wuwaClipProps(preset: WuwaPreset, rows: readonly WuwaClipFile[]): WuwaClipProps {
  const clips = new Map<string, string[]>();
  for (const { name, source } of rows) {
    if (source === undefined) continue;
    const asset = assetOf(source);
    clips.set(asset, [...(clips.get(asset) ?? []), name]);
  }
  const clipsOf = (anim: string) => clips.get(assetOf(anim)) ?? [];
  const shownIn = new Map<string, ClipSpan[]>();
  const weaponHiddenIn = new Set<string>();
  for (const prop of fixedPropsOf(preset)) {
    if (prop.by === 'effect') {
      shownIn.set(
        prop.id,
        (prop.plays ?? []).flatMap((play) => {
          const row = rows.find(({ name }) => name === play.clip);
          return row ? [spanOf(play, row)] : [];
        }),
      );
    } else {
      const anims = [...prop.battleAnims.map(({ anim }) => anim), ...prop.otherAnims];
      const names = new Set(anims.flatMap(clipsOf));
      shownIn.set(
        prop.id,
        [...names].map((clip) => ({ clip })),
      );
    }
    for (const { anim, hidesEquippedWeapon } of prop.battleAnims) {
      if (hidesEquippedWeapon) for (const clip of clipsOf(anim)) weaponHiddenIn.add(clip);
    }
  }
  return { shownIn, weaponHiddenIn: [...weaponHiddenIn].map((clip) => ({ clip })) };
}

// A play that ends within the clip's last frame lasts to its end: the two lengths are rounded
// apart, and a looping clip would show the gap
function spanOf({ clip, start, duration }: WuwaPropPlay, row: WuwaClipFile): ClipSpan {
  const end = duration === undefined ? Infinity : start + duration;
  const last = (row.duration ?? Infinity) - 1 / (row.fps ?? 30);
  return end >= last ? { clip, start } : { clip, start, end };
}

// A UE package path as both tables spell it: a clip's source keeps the file's extension, and UE
// paths are case-insensitive
function assetOf(path: string): string {
  return path.replace(/\.uasset$/i, '').toLowerCase();
}
