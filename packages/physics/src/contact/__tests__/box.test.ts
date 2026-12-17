import { describe, expect, it } from 'vitest';
import { type BoxBodies, boxOnPlane } from '../box';

const CONTACT = { restitution: 0.2, soft: 0.5, friction: 0.6 };
const DT = 1 / 60;

function box(
  position: number[],
  velocity: number[],
  spin: number[],
  rotation = [0, 0, 0, 1],
): BoxBodies {
  const length = Math.hypot(...rotation);
  return {
    position: Float64Array.from(position),
    velocity: Float32Array.from(velocity),
    rotation: Float32Array.from(rotation, (value) => value / length),
    spin: Float32Array.from(spin),
    half: Float32Array.from([0.1, 0.05, 0.03]),
  };
}

const energy = ({ velocity: v, spin: s, position: p }: BoxBodies) =>
  // The spin's share at its largest inertia: a bound
  (v[0] ** 2 + v[1] ** 2 + v[2] ** 2) / 2 +
  ((s[0] ** 2 + s[1] ** 2 + s[2] ** 2) * (0.1 ** 2 + 0.05 ** 2)) / 6 +
  9.81 * p[1];

function fall(boxes: BoxBodies, seconds: number): void {
  const { position, velocity, rotation, spin } = boxes;
  for (let t = 0; t < seconds; t += DT) {
    velocity[1] -= 9.81 * DT;
    for (let k = 0; k < 3; k++) position[k] += velocity[k] * DT;
    const [x, y, z, w] = rotation;
    const [a, b, c] = spin;
    const h = DT / 2;
    rotation.set([
      x + h * (a * w + b * z - c * y),
      y + h * (b * w + c * x - a * z),
      z + h * (c * w + a * y - b * x),
      w - h * (a * x + b * y + c * z),
    ]);
    const length = Math.hypot(...rotation);
    for (let k = 0; k < 4; k++) rotation[k] /= length;
    boxOnPlane(boxes, 0, 0, 1, 0, 0, CONTACT);
  }
}

describe('a box on a plane', () => {
  it('is left alone clear of it', () => {
    const boxes = box([0, 1, 0], [0, -3, 0], [1, 2, 3]);
    expect(boxOnPlane(boxes, 0, 0, 1, 0, 0, CONTACT)).toBe(false);
    expect(boxes.velocity[1]).toBe(-3);
  });

  it('falls tumbling, slides and comes to rest on a face', () => {
    const boxes = box([0, 1, 0], [2, 0, 1], [5, 3, -4], [0.3, 0.2, 0.5, 1]);
    const start = energy(boxes);
    fall(boxes, 5);
    expect(Math.hypot(...boxes.velocity)).toBeLessThan(0.05);
    expect(Math.hypot(...boxes.spin)).toBeLessThan(0.5);
    const rests = [0.1, 0.05, 0.03].map((half) => Math.abs(boxes.position[1] - half));
    expect(Math.min(...rests)).toBeLessThan(0.004);
    expect(energy(boxes)).toBeLessThan(start);
  });

  it('is stopped by a wall and not by what is behind it', () => {
    const boxes = box([-0.05, 5, 0], [10, 0, 0], [0, 0, 0]);
    expect(boxOnPlane(boxes, 0, -1, 0, 0, 0, CONTACT)).toBe(true);
    expect(boxes.velocity[0]).toBeLessThanOrEqual(0);
    expect(boxes.position[0]).toBeCloseTo(-0.1, 5);
  });
});

describe('a box held by its corners', () => {
  it('thrown along the ground never gains energy, however fast', () => {
    for (const speed of [2, 10, 25]) {
      const boxes = box([0, 0.1, 0], [speed, 0, 0.3 * speed], [3, 8, -5], [0.3, 0.2, 0.5, 1]);
      let was = energy(boxes);
      for (let step = 0; step < 600; step++) {
        fall(boxes, DT / 2);
        const now = energy(boxes);
        // Lifting it out of the ground a step's fall took it into gives a little height back
        expect(now).toBeLessThan(was + 0.35);
        was = Math.min(was, now);
      }
      expect(was).toBeLessThan((speed * speed) / 4);
    }
  });

  it('lies still at once on a face it is all but level on', () => {
    const boxes = box([0, 0.0301, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0.002, 1]);
    boxes.half.set([0.03, 0.03, 0.03]);
    fall(boxes, 0.5);
    expect(Math.hypot(...boxes.spin)).toBeLessThan(0.5);
    expect(Math.hypot(...boxes.velocity)).toBeLessThan(0.02);
  });
});
