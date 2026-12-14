import { describe, expect, it } from 'vitest';
import { hermiteCurve } from '../curve';

describe('hermiteCurve', () => {
  it('follows a straight line when the tangents are its slope', () => {
    const line = hermiteCurve([
      { time: 0, value: 1, inSlope: 2, outSlope: 2 },
      { time: 2, value: 5, inSlope: 2, outSlope: 2 },
    ]);
    expect(line(0.5)).toBeCloseTo(2);
    expect(line(1.5)).toBeCloseTo(4);
  });

  it('passes through its keys and holds the end values outside them', () => {
    // AIFollowSetting common walkSpeedSetting.speedCurve
    const curve = hermiteCurve([
      { time: 0, value: 0.75, inSlope: 0.8333333, outSlope: 0.8333333 },
      { time: 0.3, value: 1, inSlope: 0.06425485, outSlope: 0 },
      { time: 0.7, value: 1, inSlope: -0, outSlope: 0.15844858 },
      { time: 1, value: 1.1, inSlope: 0.3333334, outSlope: 0.3333334 },
    ]);
    expect(curve(-1)).toBe(0.75);
    expect(curve(0.3)).toBe(1);
    // Flat tangents on both sides keep the span between equal keys flat
    expect(curve(0.5)).toBeCloseTo(1, 10);
    expect(curve(1)).toBe(1.1);
    expect(curve(3)).toBe(1.1);
    // Hermite: h00·p0 + h10·Δ·m0 + h01·p1 + h11·Δ·m1 at t = 0.5 over [0, 0.3]
    expect(curve(0.15)).toBeCloseTo(
      0.5 * 0.75 + 0.125 * 0.3 * 0.8333333 + 0.5 - 0.125 * 0.3 * 0.06425485,
      10,
    );
  });

  it('steps where a tangent is infinite', () => {
    const curve = hermiteCurve([
      { time: 0, value: 0.75, inSlope: 0, outSlope: 0 },
      { time: 0.7, value: 0.75, inSlope: Infinity, outSlope: -0.13597928 },
      { time: 2, value: 0, inSlope: -0.5769231, outSlope: -0.5769231 },
    ]);
    expect(curve(0.5)).toBeCloseTo(0.75, 10);
    expect(curve(0.7)).toBe(0.75);
  });

  it('rejects keys out of order', () => {
    expect(() =>
      hermiteCurve([
        { time: 1, value: 0, inSlope: 0, outSlope: 0 },
        { time: 0, value: 0, inSlope: 0, outSlope: 0 },
      ]),
    ).toThrow();
  });
});

describe('weighted curve keys', () => {
  const plain = [
    { time: 0, value: 1, inSlope: 0, outSlope: -3 },
    { time: 0.5, value: 0.2, inSlope: 1, outSlope: 1 },
  ];

  it('is the Hermite spline when every weight is 1/3', () => {
    const hermite = hermiteCurve(plain);
    const weighted = hermiteCurve([
      { ...plain[0], outWeight: 1 / 3 },
      { ...plain[1], inWeight: 1 / 3 },
    ]);
    for (const t of [0.05, 0.17, 0.3, 0.45]) expect(weighted(t)).toBeCloseTo(hermite(t), 6);
  });

  it('follows the Bézier its handles make', () => {
    // A zero out handle and a full-span in handle, flat slopes
    const curve = hermiteCurve([
      { time: 0, value: 0, inSlope: 0, outSlope: 0, outWeight: 0 },
      { time: 1, value: 1, inSlope: 0, outSlope: 0, inWeight: 1 },
    ]);
    // Handles at x 0 and 0: x(u) = u³, y(u) = 3u²(1-u) + u³ = 3u² - 2u³
    const u = Math.cbrt(0.5);
    expect(curve(0.5)).toBeCloseTo(3 * u * u - 2 * u * u * u, 6);
    expect(curve(0)).toBe(0);
    expect(curve(1)).toBe(1);
  });
});
