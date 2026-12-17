import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../../content/standard';
import { compileRules } from '../../core/rules';
import { PROP_ROW, PropBodies } from '../props';

const rules = compileRules(STANDARD_CONTENT);
const wood = rules.substances.find((substance) => substance.id === 'wood')!.index;
const LEAF = { parts: [{ substance: 'wood', mass: 1e-3 }], area: 8e-3, gap: 1e-3 };

function props(): PropBodies {
  return new PropBodies(rules, [LEAF]);
}

// kg of wood in every reacting prop
function woodIn(held: PropBodies): number {
  let kg = 0;
  for (const prop of held.carriers) for (const layer of prop.layers) kg += layer.masses[wood];
  return kg;
}

describe('loose props as carriers', () => {
  it('makes a carrier of each prop, of its kind at its size, in the box it was laid in', () => {
    const held = props();
    held.enter(0, 0, 1);
    held.enter(1, 0, 4);
    held.place(0, 0, 0, 0, 0.07, 0.002, 0.05);
    held.place(1, 1, 0, 0, 0.2, 0.2, 0.2);
    held.prepare(0.05);
    expect(held.carriers).toHaveLength(2);
    const [small, large] = held.carriers;
    expect(small.mass).toBeCloseTo(1e-3, 9);
    expect(small.body.area).toBeCloseTo(8e-3, 6);
    expect(large.mass).toBeCloseTo(4e-3, 9);
    expect(large.body.area).toBeCloseTo(4 * 8e-3, 6);
    expect(small.gap).toBe(1e-3);
    expect(small.body.outside).toBeCloseTo(2 * (0.07 * 0.002 + 0.002 * 0.05 + 0.05 * 0.07), 9);
    // A box about a prop lying aslant shows no more than the prop's surface
    expect(large.body.outside).toBeCloseTo(large.body.area, 9);
  });

  it('says nothing of a prop before it reported, and then what it holds', () => {
    const held = props();
    held.enter(7, 0, 1);
    held.place(7, 1, 2, 3, 0.1, 0.01, 0.1);
    expect(held.rowOf(7)).toBe(-1);
    expect(held.reported).toBeLessThan(held.applied);
    held.prepare(0.05);
    held.report();
    const row = held.rowOf(7);
    expect(row).toBe(0);
    expect(held.reported).toBe(held.applied);
    expect(held.rows[row + PROP_ROW.index]).toBe(7);
    expect(held.rows[row + PROP_ROW.mass]).toBeCloseTo(1e-3, 9);
    expect(held.rows[row + PROP_ROW.temperature]).toBeCloseTo(293.15, 6);
    expect([...held.rows.subarray(row + PROP_ROW.x, row + PROP_ROW.x + 3)]).toEqual([1, 2, 3]);
    expect(held.rows[row + PROP_ROW.power]).toBe(0);
  });

  it('keeps what a parked prop held for when it reacts again', () => {
    const held = props();
    held.enter(0, 0, 1);
    held.enter(1, 0, 1);
    held.carriers[0].layers[0].masses[wood] = 0.25e-3;
    held.park(0);
    held.park(1);
    expect(held.carriers).toHaveLength(0);
    held.enter(0, 0, 1);
    expect(woodIn(held)).toBeCloseTo(0.25e-3, 12);
    // Out of the world with what it held: the same index is a fresh prop afterwards
    held.discard(1);
    held.enter(1, 0, 1);
    expect(woodIn(held)).toBeCloseTo(1.25e-3, 12);
  });

  it('lists a prop that burnt away and lets its carrier go', () => {
    const held = props();
    held.enter(3, 0, 1);
    held.enter(6, 0, 1);
    held.place(3, 0, 0, 0, 0.1, 0.01, 0.1);
    held.place(6, 1, 0, 0, 0.1, 0.01, 0.1);
    held.prepare(0.05);
    for (const layer of held.carriers[0].layers) layer.mass = 0;
    held.report();
    expect(held.burnt).toEqual([3]);
    expect(held.carriers).toHaveLength(1);
    expect(held.count).toBe(1);
    expect(held.rowOf(3)).toBe(-1);
    expect(held.rowOf(6)).toBe(0);
    // It reacts no more: a call about it does nothing
    held.heat(3, 1500, 60, 0.05);
    expect(held.carriers).toHaveLength(1);
  });

  it('gives a prop all the heat laid on it, however late it is stepped', () => {
    const held = props();
    held.enter(0, 0, 1);
    const [prop] = held.carriers;
    held.prepare(0.05);
    expect(prop.acting).toHaveLength(0);
    // Half a second of it, frame by frame, with no step meanwhile
    for (let frame = 0; frame < 32; frame++) held.heat(0, 1500, 60, 1 / 64);
    let given = 0;
    for (let step = 0; step < 20; step++) {
      held.prepare(0.04);
      for (const source of prop.acting) {
        if (source.kind === 'bath') given += source.conductance * 0.04;
      }
    }
    expect(given).toBeCloseTo(60 * 0.5, 9);
    expect(prop.acting).toHaveLength(0);
  });

  it("uses a prop's record and its rows again", () => {
    const held = props();
    held.enter(0, 0, 1);
    held.prepare(0.05);
    held.report();
    const [record] = held.carriers;
    const { rows } = held;
    held.park(0);
    held.report();
    expect(held.count).toBe(0);
    held.enter(11, 0, 1);
    held.prepare(0.05);
    held.report();
    expect(held.carriers[0]).toBe(record);
    expect(record.index).toBe(11);
    expect(held.rows).toBe(rows);
  });
});
