import { describe, expect, it } from 'vitest';
import { Scope } from '../../../core/spatial/Scope';
import { PropPile } from '../../../components/physics/PropPile';
import { flightIn, STILL_AIR } from './flights';

const FLAT = [0, 0, 0, 1];

describe('PropPile', () => {
  it('stacks props in a cell and lifts them from the top', () => {
    const pile = new PropPile(4, 1);
    pile.add(0, [0.2, 0, 0.2], FLAT, 0.1);
    pile.add(1, [0.5, 0.1, 0.5], FLAT, 0.1);
    pile.add(2, [3.5, 0, 0.5], FLAT, 0.1);
    expect(pile.topAt(0.9, 0.9)).toBeCloseTo(0.15);
    expect(pile.topAt(3.1, 0.1)).toBeCloseTo(0.05);
    expect(pile.topAt(1.5, 0.5)).toBeUndefined();

    pile.lift(
      new Scope().sphere(0, 0, 0, 1),
      () => 1,
      (out, offset, position) => out.set([position[0], 1, 0], offset),
      { individual: Infinity },
      1,
    );
    // The far cell is out of reach; the near one loses its top prop
    expect(pile.topAt(0.5, 0.5)).toBeCloseTo(0.05);
    expect(pile.topAt(3.5, 0.5)).toBeCloseTo(0.05);
    const left: [number, number[]][] = [];
    pile.release(10, (index, velocity, offset) =>
      left.push([index, [...velocity.subarray(offset, offset + 3)]]),
    );
    expect(left).toEqual([[1, [0.5, 1, 0]]]);
    expect(pile.holds(1)).toBe(false);
    expect(pile.holds(0)).toBe(true);
  });

  it('releases a budget a call and skips props put elsewhere meanwhile', () => {
    const pile = new PropPile(3, 1);
    for (let i = 0; i < 3; i++) pile.add(i, [0.5, i * 0.1, 0.5], FLAT, 0.1);
    pile.lift(
      new Scope().sphere(0.5, 0, 0.5, 1),
      () => Infinity,
      () => {},
      { individual: Infinity },
      1,
    );
    expect(pile.topAt(0.5, 0.5)).toBeUndefined();
    pile.remove(1);
    const left: number[] = [];
    pile.release(1, (index) => left.push(index));
    expect(left).toEqual([2]);
    pile.release(5, (index) => left.push(index));
    expect(left).toEqual([2, 0]);
    expect(pile.size).toBe(0);
  });

  it('forgets a removed prop and lowers its heap', () => {
    const pile = new PropPile(2, 1);
    pile.add(0, [0.5, 0, 0.5], FLAT, 0.1);
    pile.add(1, [0.5, 0.1, 0.5], FLAT, 0.1);
    pile.remove(1);
    expect(pile.topAt(0.5, 0.5)).toBeCloseTo(0.05);
    pile.remove(0);
    expect(pile.topAt(0.5, 0.5)).toBeUndefined();
  });

  it('flies what a lift does not give bodies and lands it back in a heap', () => {
    const pile = new PropPile(3, 1);
    for (let i = 0; i < 3; i++) pile.add(i, [0.5, i * 0.1, 0.5], FLAT, 0.1);
    pile.lift(
      new Scope().sphere(0.5, 0, 0.5, 1),
      () => Infinity,
      (out, offset) => out.set([2, 3, 0], offset),
      { individual: 1 },
      1,
    );
    expect(pile.airborne).toBe(2);
    const bodies: number[] = [];
    pile.release(5, (index) => bodies.push(index));
    expect(bodies).toEqual([2]);
    let moved = 0;
    for (let frame = 0; frame < 300 && pile.airborne > 0; frame++) {
      pile.advance(1 / 60, 9.81, STILL_AIR, () => moved++);
    }
    expect(moved).toBeGreaterThan(2);
    expect(pile.airborne).toBe(0);
    expect(pile.size).toBe(2);
    // Thrown across at 2 m/s, the air's drag takes its speed within a few tenths of a metre
    // (no drag would carry it on for 0.8 m), and it comes back down to the ground the column
    // stood on
    const x = pile.pose[0];
    expect(x).toBeGreaterThan(0.6);
    expect(x).toBeLessThan(1);
    expect(pile.pose[1]).toBeGreaterThanOrEqual(0);
    expect(pile.pose[1]).toBeLessThan(0.2);
  });

  it('carries what flies in moving air along with it', () => {
    // A wind across with an updraft about the leaf's fall, so it stays up
    const pile = new PropPile(1, 1);
    pile.add(0, [0.5, 0.05, 0.5], FLAT, 0.1);
    pile.lift(
      new Scope().sphere(0.5, 0, 0.5, 1),
      () => Infinity,
      (out, offset) => out.set([0, 10, 0], offset),
      {
        individual: 0,
      },
      1,
    );
    const wind = flightIn([2, 1.05, 0]);
    for (let frame = 0; frame < 30; frame++) pile.advance(1 / 60, 9.81, wind, () => {});
    expect(pile.pose[1]).toBeGreaterThan(0.1);
    expect(pile.airborne).toBe(1);
    // Half a second in, moving at about the wind's speed across it
    const before = pile.pose[0];
    pile.advance(1 / 60, 9.81, wind, () => {});
    expect(Math.abs((pile.pose[0] - before) * 60 - 2)).toBeLessThan(0.2);
  });

  it('leaves what flies unseen unturned, and turns it as far as its flight when seen', () => {
    const wind = flightIn([2, 1.05, 0]);
    const flown = (unseenFrames: number) => {
      const pile = new PropPile(1, 1);
      pile.add(0, [0.5, 0.05, 0.5], FLAT, 0.1);
      pile.lift(
        new Scope().sphere(0.5, 0, 0.5, 1),
        () => Infinity,
        (out, offset) => out.set([0, 10, 0], offset),
        { individual: 0 },
        1,
      );
      pile.advance(1 / 60, 9.81, wind, () => {});
      const turnBefore = [...pile.pose.subarray(3, 7)];
      for (let frame = 0; frame < unseenFrames; frame++) {
        pile.advance(
          1 / 60,
          9.81,
          wind,
          () => {},
          () => false,
        );
      }
      const turnUnseen = [...pile.pose.subarray(3, 7)];
      for (let frame = unseenFrames; frame < 21; frame++) {
        pile.advance(1 / 60, 9.81, wind, () => {});
      }
      return { turnBefore, turnUnseen, pose: [...pile.pose.subarray(0, 7)] };
    };
    const unseen = flown(20);
    const seen = flown(0);
    expect(unseen.turnUnseen).toEqual(unseen.turnBefore);
    expect(unseen.pose).toEqual(seen.pose);
    expect(seen.pose.slice(3)).not.toEqual(seen.turnBefore);
  });

  it('strikes a flying prop once, and again only when the blow is well past', () => {
    const pile = new PropPile(1, 1);
    pile.add(0, [0.5, 0.05, 0.5], FLAT, 0.1);
    pile.lift(
      new Scope().sphere(0.5, 0, 0.5, 1),
      () => Infinity,
      (out, offset) => out.set([0, 10, 0], offset),
      { individual: 0 },
      1,
    );
    const wind = flightIn([0, 1.05, 0]);
    pile.advance(1 / 60, 9.81, wind, () => {});
    let struck = 0;
    const strike = () =>
      pile.strikeFlying(
        new Scope().sphere(0.5, 0, 0.5, 100),
        () => true,
        () => struck++,
        1,
      );
    strike();
    strike();
    expect(struck).toBe(1);
    // Three frames on the blade is still in it; a tenth of a second on, another blow lands
    for (let frame = 0; frame < 3; frame++) pile.advance(1 / 60, 9.81, wind, () => {});
    strike();
    expect(struck).toBe(1);
    for (let frame = 0; frame < 4; frame++) pile.advance(1 / 60, 9.81, wind, () => {});
    strike();
    expect(struck).toBe(2);
  });

  it('slides what lands on a steep heap down its side, so heaps stand as cones', () => {
    const pile = new PropPile(200, 1);
    for (let i = 0; i < 200; i++) {
      pile.add(i, [0.5, 0.05, 0.5], FLAT, 0.1);
    }
    // A column would stand 20 high; a cone of slope REPOSE spreads them over the cells around
    const peak = pile.topAt(0.5, 0.5)!;
    expect(peak).toBeLessThan(3);
    expect(pile.topAt(1.5, 0.5)).toBeDefined();
    expect(pile.topAt(1.5, 0.5)!).toBeLessThan(peak);
    expect(pile.size).toBe(200);
  });

  it("turns a flying prop back from a capsule it has run into, and takes the capsule's motion", () => {
    const pile = new PropPile(2, 1);
    pile.loft(0, [0.45, 1, 0], [0, 0, 0, 1], [-2, 0, 0], 0.01, 0, 1);
    pile.loft(1, [0, 3, 0], [0, 0, 0, 1], [-2, 0, 0], 0.01, 0, 1);
    pile.meetCapsule([0, 1, 0], [0, 0, 0], 0.5, 0.5, 0.2, 9.8, 1, () => true);
    let v0 = 0;
    let v1 = 0;
    pile.drifting((index, velocity, offset) => {
      if (index === 0) v0 = velocity[offset];
      else v1 = velocity[offset];
    });
    // Inside the capsule's side: put on its surface, its closing speed turned by the restitution
    expect(pile.pose[0]).toBeCloseTo(0.5, 5);
    expect(v0).toBeCloseTo(0.4, 5);
    // Above the capsule's cap: untouched
    expect(v1).toBeCloseTo(-2, 5);
    // A capsule moving into a prop at rest against it carries it along
    pile.loft(0, [0.45, 1, 0], [0, 0, 0, 1], [0, 0, 0], 0.01, 0, 1);
    pile.meetCapsule([0, 1, 0], [3, 0, 0], 0.5, 0.5, 0, 9.8, 1, () => true);
    pile.drifting((index, velocity, offset) => {
      if (index === 0) v0 = velocity[offset];
    });
    expect(v0).toBeCloseTo(3, 5);
  });
});
