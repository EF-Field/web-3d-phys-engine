import type { CutsceneBlurRange, CutsceneFocus, CutsceneLensFocus } from './types';

export function isLensFocus<N>(focus: CutsceneFocus<N>): focus is CutsceneLensFocus<N> {
  return focus.distance !== undefined;
}

/** The same focus with each of its numbers put through `map`. */
export function mapFocus<A, B>(focus: CutsceneFocus<A>, map: (value: A) => B): CutsceneFocus<B> {
  if (isLensFocus(focus)) {
    return {
      distance: map(focus.distance),
      aperture: map(focus.aperture),
      focalLength: map(focus.focalLength),
    };
  }
  const range = ({ start, end, radius }: CutsceneBlurRange<A>): CutsceneBlurRange<B> => ({
    start: map(start),
    end: map(end),
    radius: map(radius),
  });
  return {
    ...(focus.near && { near: range(focus.near) }),
    ...(focus.far && { far: range(focus.far) }),
  };
}
