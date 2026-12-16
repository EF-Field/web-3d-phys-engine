import RAPIER from '@dimforge/rapier3d-simd-compat';
import { beforeAll, describe, expect, it } from 'vitest';
import { ParticleRandom } from '../../rendering/particles/random';
import { hullDistance, segmentDistance } from '../props/facts/hull';

const ORIGIN = { x: 0, y: 0, z: 0 };
const UNTURNED = { x: 0, y: 0, z: 0, w: 1 };

describe('the distance to the hull of four points', () => {
  beforeAll(async () => {
    await RAPIER.init();
  });

  it("is what the physics engine finds, of a blade's twisted sweep", () => {
    const random = new ParticleRandom(7);
    const about = (size: number) => (random.next() - 0.5) * size;
    let compared = 0;
    for (let n = 0; n < 100; n++) {
      // A blade a metre long that went a few tenths of a metre, turning as it went
      const corners = new Float32Array(12);
      for (let k = 0; k < 12; k++) corners[k] = about(k % 3 === 1 ? 1 : 0.3) + (k >= 6 ? 0.2 : 0);
      const shape = new RAPIER.ConvexPolyhedron(corners, null);
      const built = shape.intoRaw();
      if (!built) continue;
      built.free();
      for (let m = 0; m < 50; m++) {
        const p = { x: about(2), y: about(2), z: about(2) };
        const projection = shape.projectPoint(ORIGIN, UNTURNED, p, true);
        const q = projection.point;
        const far = projection.isInside ? 0 : Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z);
        expect(Math.abs(hullDistance(corners, p.x, p.y, p.z) - far)).toBeLessThan(1e-3);
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(2500);
  });

  it('takes four points in a plane as the quad they span, in whatever order', () => {
    for (const corners of [
      [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
      [0, 0, 0, 1, 1, 0, 1, 0, 0, 0, 1, 0],
    ]) {
      expect(hullDistance(corners, 0.5, 0.5, 0)).toBeCloseTo(0, 9);
      expect(hullDistance(corners, 0.9, 0.1, 0.25)).toBeCloseTo(0.25, 9);
      expect(hullDistance(corners, 0.1, 0.9, -0.25)).toBeCloseTo(0.25, 9);
      expect(hullDistance(corners, 2, 0.5, 0)).toBeCloseTo(1, 9);
      expect(hullDistance(corners, 2, 2, 0)).toBeCloseTo(Math.SQRT2, 9);
    }
  });

  it('is 0 within a tetrahedron, and the way to its nearest face outside it', () => {
    const corners = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
    expect(hullDistance(corners, 0.1, 0.1, 0.1)).toBe(0);
    expect(hullDistance(corners, 0.2, 0.2, -0.5)).toBeCloseTo(0.5, 9);
    expect(hullDistance(corners, -1, -1, -1)).toBeCloseTo(Math.sqrt(3), 9);
  });

  it('takes corners that fall together as one: a blade turning about its near end', () => {
    const corners = [0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 4];
    expect(hullDistance(corners, 1, 0.5, 1)).toBeCloseTo(0.5, 9);
    expect(hullDistance(corners, 4, 0, 4)).toBeCloseTo(2 * Math.SQRT2, 9);
    expect(hullDistance([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], 1, 3, 1)).toBeCloseTo(2, 9);
  });

  it('takes four points on a line as the segment they span', () => {
    const corners = [0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0];
    expect(hullDistance(corners, 1.5, 2, 0)).toBeCloseTo(2, 9);
    expect(hullDistance(corners, 5, 0, 0)).toBeCloseTo(2, 9);
    expect(segmentDistance([1.5, 2, 0], [0, 0, 0], [3, 0, 0])).toBeCloseTo(2, 9);
  });
});
