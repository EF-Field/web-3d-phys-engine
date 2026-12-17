import { describe, expect, it } from 'vitest';
import { Scope } from '../../../core/spatial/Scope';
import type { Layers } from '../props/modules/Heap';
import type { Given, Leave } from '../props/modules/PropModule';
import type { FlightLaws } from '../props/modules/Flight';
import { flightIn, STILL_AIR } from './flights';
import { moduleField } from './moduleView';

// Props a tenth high, over columns a unit wide
function field(count: number) {
  const { rows, heap, flight, embodied, lay } = moduleField(count, 1, 0.1);
  return {
    pose: rows.pose,
    velocity: rows.velocity,
    heap,
    flight,
    embodied,
    lay,
    remove: (index: number) => rows.give(index, 0),
    lift: (layers: Layers, given: Given, leave: Leave) =>
      heap.lift(new Scope().sphere(0.5, 0, 0.5, 1), layers, given, leave),
    loft(index: number, position: [number, number, number], velocity: [number, number, number]) {
      rows.enter(index, position, [0, 0, 0, 1], velocity);
      flight.take(index, 0);
    },
    advance(laws: FlightLaws, moved = (_: number) => {}) {
      rows.time += 1 / 60;
      flight.advance(1 / 60, laws, moved);
    },
  };
}

describe('heaps and what flies out of them', () => {
  it('stacks props in a cell and lifts them from the top', () => {
    const props = field(4);
    props.lay(0, [0.2, 0, 0.2]);
    props.lay(1, [0.5, 0.1, 0.5]);
    props.lay(2, [3.5, 0, 0.5]);
    expect(props.heap.topAt(0.9, 0.9)).toBeCloseTo(0.15);
    expect(props.heap.topAt(3.1, 0.1)).toBeCloseTo(0.05);
    expect(props.heap.topAt(1.5, 0.5)).toBeUndefined();

    props.lift(
      () => 1,
      (out, offset, position) => out.set([position[0], 1, 0], offset),
      { body: true },
    );
    // The far cell is out of reach; the near one loses its top prop
    expect(props.heap.topAt(0.5, 0.5)).toBeCloseTo(0.05);
    expect(props.heap.topAt(3.5, 0.5)).toBeCloseTo(0.05);
    // It waits for a body, with the velocity it was given
    expect(props.embodied.size).toBe(1);
    expect([...props.velocity.subarray(3, 6)]).toEqual([0.5, 1, 0]);
    expect(props.heap.size).toBe(2);
  });

  it('forgets a removed prop and lowers its heap', () => {
    const props = field(2);
    props.lay(0, [0.5, 0, 0.5]);
    props.lay(1, [0.5, 0.1, 0.5]);
    props.remove(1);
    expect(props.heap.topAt(0.5, 0.5)).toBeCloseTo(0.05);
    props.remove(0);
    expect(props.heap.topAt(0.5, 0.5)).toBeUndefined();
  });

  it('flies what a lift gives no bodies and lands it back in a heap', () => {
    const props = field(3);
    for (let i = 0; i < 3; i++) props.lay(i, [0.5, i * 0.1, 0.5]);
    props.lift(
      () => Infinity,
      (out, offset) => out.set([2, 3, 0], offset),
      {},
    );
    expect(props.flight.size).toBe(3);
    let moved = 0;
    for (let frame = 0; frame < 300 && props.flight.size > 0; frame++) {
      props.advance(STILL_AIR, () => moved++);
    }
    expect(moved).toBeGreaterThan(2);
    expect(props.flight.size).toBe(0);
    expect(props.heap.size).toBe(3);
    // Thrown across at 2 m/s, the air's drag takes its speed within a few tenths of a metre
    // (no drag would carry it on for 0.8 m), and it comes back down to the ground the column
    // stood on
    const x = props.pose[0];
    expect(x).toBeGreaterThan(0.6);
    expect(x).toBeLessThan(1);
    expect(props.pose[1]).toBeGreaterThanOrEqual(0);
    expect(props.pose[1]).toBeLessThan(0.2);
  });

  it('carries what flies in moving air along with it', () => {
    // A wind across with an updraft about the leaf's fall, so it stays up
    const props = field(1);
    props.lay(0, [0.5, 0.05, 0.5]);
    props.lift(
      () => Infinity,
      (out, offset) => out.set([0, 10, 0], offset),
      {},
    );
    const wind = flightIn([2, 1.05, 0]);
    for (let frame = 0; frame < 30; frame++) props.advance(wind);
    expect(props.pose[1]).toBeGreaterThan(0.1);
    expect(props.flight.size).toBe(1);
    // Half a second in, moving at about the wind's speed across it
    const before = props.pose[0];
    props.advance(wind);
    expect(Math.abs((props.pose[0] - before) * 60 - 2)).toBeLessThan(0.2);
  });

  it('leaves what flies unseen unturned, and turns it as far as its flight when seen', () => {
    const wind = flightIn([2, 1.05, 0]);
    const flown = (unseenFrames: number) => {
      const props = field(1);
      props.lay(0, [0.5, 0.05, 0.5]);
      props.lift(
        () => Infinity,
        (out, offset) => out.set([0, 10, 0], offset),
        {},
      );
      props.advance(wind);
      const turnBefore = [...props.pose.subarray(3, 7)];
      for (let frame = 0; frame < unseenFrames; frame++) {
        props.advance({ ...wind, seen: () => false });
      }
      const turnUnseen = [...props.pose.subarray(3, 7)];
      for (let frame = unseenFrames; frame < 21; frame++) {
        props.advance(wind);
      }
      return { turnBefore, turnUnseen, pose: [...props.pose.subarray(0, 7)] };
    };
    const unseen = flown(20);
    const seen = flown(0);
    expect(unseen.turnUnseen).toEqual(unseen.turnBefore);
    expect(unseen.pose).toEqual(seen.pose);
    expect(seen.pose.slice(3)).not.toEqual(seen.turnBefore);
  });

  it('strikes a flying prop once, and again only when the blow is well past', () => {
    const props = field(1);
    props.lay(0, [0.5, 0.05, 0.5]);
    props.lift(
      () => Infinity,
      (out, offset) => out.set([0, 10, 0], offset),
      {},
    );
    const wind = flightIn([0, 1.05, 0]);
    props.advance(wind);
    let struck = 0;
    const strike = () =>
      props.flight.strikeIn(
        new Scope().sphere(0.5, 0, 0.5, 100),
        () => true,
        () => struck++,
      );
    strike();
    strike();
    expect(struck).toBe(1);
    // Three frames on the blade is still in it; a tenth of a second on, another blow lands
    for (let frame = 0; frame < 3; frame++) props.advance(wind);
    strike();
    expect(struck).toBe(1);
    for (let frame = 0; frame < 4; frame++) props.advance(wind);
    strike();
    expect(struck).toBe(2);
  });

  it('slides what lands on a steep heap down its side, so heaps stand as cones', () => {
    const props = field(200);
    for (let i = 0; i < 200; i++) {
      props.lay(i, [0.5, 0.05, 0.5]);
    }
    // A column would stand 20 high; a cone of slope REPOSE spreads them over the cells around
    const peak = props.heap.topAt(0.5, 0.5)!;
    expect(peak).toBeLessThan(3);
    expect(props.heap.topAt(1.5, 0.5)).toBeDefined();
    expect(props.heap.topAt(1.5, 0.5)!).toBeLessThan(peak);
    expect(props.heap.size).toBe(200);
  });

  it("turns a flying prop back from a capsule it has run into, and takes the capsule's motion", () => {
    const props = field(2);
    props.loft(0, [0.45, 1, 0], [-2, 0, 0]);
    props.loft(1, [0, 3, 0], [-2, 0, 0]);
    props.flight.meetCapsule([0, 1, 0], [0, 0, 0], 0.5, 0.5, 0.2, () => true);
    let v0 = 0;
    let v1 = 0;
    props.flight.drifting((index, velocity, offset) => {
      if (index === 0) v0 = velocity[offset];
      else v1 = velocity[offset];
    });
    // Inside the capsule's side: put on its surface, its closing speed turned by the restitution
    expect(props.pose[0]).toBeCloseTo(0.5, 5);
    expect(v0).toBeCloseTo(0.4, 5);
    // Above the capsule's cap: untouched
    expect(v1).toBeCloseTo(-2, 5);
    // A capsule moving into a prop at rest against it carries it along
    props.loft(0, [0.45, 1, 0], [0, 0, 0]);
    props.flight.meetCapsule([0, 1, 0], [3, 0, 0], 0.5, 0.5, 0, () => true);
    props.flight.drifting((index, velocity, offset) => {
      if (index === 0) v0 = velocity[offset];
    });
    expect(v0).toBeCloseTo(3, 5);
  });
});
