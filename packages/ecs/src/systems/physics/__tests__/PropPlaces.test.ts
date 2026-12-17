import { describe, expect, it } from 'vitest';
import { Scope } from '../../../core/spatial/Scope';
import { SpatialIndex } from '../../../core/spatial/SpatialIndex';
import { PropPlaces } from '../props/main/PropPlaces';
import { POSE_FLOATS } from '../props/protocol';

describe('where the props are on the main thread', () => {
  it('finds the props where the last results left them, none that is out of the world', () => {
    const poses = new Float32Array(3 * POSE_FLOATS);
    const places = new PropPlaces(poses, 4, new SpatialIndex(), 'props');
    const lay = (index: number, x: number, scale = 1) => {
      poses.set([x, 1, 0, 0, 0, 0, 1, scale], index * POSE_FLOATS);
      places.moved(index);
    };
    const near = new Scope().sphere(0, 1, 0, 1);
    const found = () => {
      const { items, count } = places.select(near);
      return [...items.subarray(0, count)].sort((a, b) => a - b);
    };
    expect(found()).toEqual([]);
    lay(0, 0);
    lay(1, 0.5);
    lay(2, 40);
    expect(found()).toEqual([0, 1]);
    // Moved twice before it is looked for, away and back; one gone, one come
    lay(0, 40);
    lay(0, 0.2);
    lay(1, 0.5, 0);
    lay(2, -0.5);
    expect(found()).toEqual([0, 2]);
  });
});
