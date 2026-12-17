import { SpatialGrid } from '@ecs/core/spatial/SpatialGrid';
import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../content/standard';
import { createBody } from '../core/body';
import { exposeToFire, FireHeat } from '../core/contact';
import { type Fire, findFires } from '../core/fire';
import { findFireLight, lightByFires } from '../core/fireLight';
import {
  findExposures,
  flameExposure,
  type Placed,
  type PlacedExposure,
  type Vec3,
  washOnce,
} from '../core/geometry';
import { compileRules } from '../core/rules';

const rules = compileRules(STANDARD_CONTENT);
const DT = 0.05;
const STILL: Vec3 = [0, 0, 0];

function random(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 16807) % 2147483647) / 2147483647;
}

// `count` leaves strewn over a disc `radius` m wide, those within `alight` m of its middle burning
function strewn(count: number, radius: number, alight: number): Placed[] {
  const next = random(5);
  return Array.from({ length: count }, () => {
    const away = radius * Math.sqrt(next());
    const turn = 2 * Math.PI * next();
    const body = createBody(rules, {
      parts: [{ substance: 'wood', mass: 1e-3 }],
      temperature: 300 + 200 * next(),
      area: 8e-3,
    });
    if (away < alight) {
      const power = 100 + 400 * next();
      Object.assign(body.flame, {
        power,
        diameter: 0.05,
        height: 0.1,
        temperature: 1200 + 200 * next(),
        emissivity: 0.04,
        radiated: 0.1 * power,
      });
    }
    return {
      body,
      box: {
        center: [away * Math.cos(turn), 0.1 * next(), away * Math.sin(turn)],
        size: [0.04 + 0.04 * next(), 0.005 + 0.03 * next(), 0.04 + 0.04 * next()],
      },
    };
  });
}

function heatsOf(fires: readonly Fire[], placed: readonly Placed[]): FireHeat[] {
  return fires.map(
    ({ members }) =>
      new FireHeat(
        members.map((index) => ({ body: placed[index].body })),
        DT,
      ),
  );
}

// Every fire on every leaf, the faint ones too
function everyPair(
  placed: readonly Placed[],
  fires: readonly Fire[],
  wind: Vec3,
): PlacedExposure[] {
  const exposures = fires.flatMap(({ flame, box, members }, source) =>
    placed.flatMap((item, target) =>
      members.length === 1 && members[0] === target
        ? []
        : [{ source, target, ...flameExposure(flame, box, item.box, wind) }],
    ),
  );
  washOnce(exposures, placed.length);
  return exposures;
}

const left = (heats: readonly FireHeat[]) => heats.reduce((sum, { all }) => sum + all, 0);

function expose(
  placed: readonly Placed[],
  fires: readonly Fire[],
  heats: readonly FireHeat[],
  exposures: readonly PlacedExposure[],
): void {
  for (const each of exposures) {
    const { flame } = fires[each.source];
    exposeToFire(rules, flame, heats[each.source], placed[each.target].body, each, DT);
  }
}

function lit(placed: Placed[], wind = STILL): { given: number; pairs: number } {
  const fires = findFires(rules, placed);
  const heats = heatsOf(fires, placed);
  const had = left(heats);
  const open = placed.map(() => 1);
  const members = placed.map((_, index) => index);
  const light = findFireLight(placed, members, fires, wind, open, new SpatialGrid(1));
  lightByFires(rules, light, fires, heats, placed, DT);
  // In the order the pairs come in: what one takes is not left for the next
  light.near.sort((a, b) => a.source - b.source || a.target - b.target);
  expose(placed, fires, heats, light.near);
  return { given: had - left(heats), pairs: light.near.length };
}

const taken = (placed: readonly Placed[]) => placed.map(({ body }) => body.ledger.flame);

describe('what fires send over many bodies', () => {
  it.each([
    ['in still air', STILL],
    ['leaning in wind', [2, 0, 1] as Vec3],
  ])('is about what each would send to each, %s', (_, wind) => {
    const each = strewn(1500, 2, 0.6);
    const fires = findFires(rules, each);
    expose(each, fires, heatsOf(fires, each), everyPair(each, fires, wind));
    const cells = strewn(1500, 2, 0.6);
    const { pairs } = lit(cells, wind);
    expect(pairs).toBeLessThan((fires.length * cells.length) / 2);
    const a = taken(each);
    const b = taken(cells);
    let off = 0;
    let all = 0;
    let far = 0;
    let farOff = 0;
    each.forEach(({ box }, i) => {
      off += (a[i] - b[i]) ** 2;
      all += a[i] ** 2;
      if (Math.hypot(box.center[0], box.center[2]) < 1.2) return;
      far += a[i];
      farOff += Math.abs(a[i] - b[i]);
    });
    expect(Math.sqrt(off / all)).toBeLessThan(0.02);
    expect(farOff / far).toBeLessThan(0.1);
  });

  it('gives the bodies what it takes of the flames', () => {
    const placed = strewn(1500, 2, 0.6);
    const { given } = lit(placed);
    expect(given).toBeGreaterThan(0);
    const got = taken(placed).reduce((sum, heat) => sum + heat, 0);
    expect(got).toBeCloseTo(given, 6);
  });

  it('gives no more than the flames have, and takes nothing of a body as hot as they are', () => {
    const placed = strewn(1500, 2, 0.6);
    // Radiating far more than they release
    for (const { body } of placed) {
      body.flame.radiated *= 1e4;
      if (body.flame.power > 0) body.flame.temperature = 1300;
    }
    const hot = placed.findIndex(({ body }) => !(body.flame.power > 0));
    placed[hot].body.temperature = 1800;
    placed[hot].box.center = [1.9, 0, 0];
    const had = placed.reduce((sum, { body }) => sum + body.flame.power * DT, 0);
    const { given } = lit(placed);
    expect(given).toBeLessThanOrEqual(had * (1 + 1e-9));
    for (const { body } of placed) expect(Number.isFinite(body.temperature)).toBe(true);
    expect(placed[hot].body.ledger.flame).toBeCloseTo(0, 9);
  });
});
