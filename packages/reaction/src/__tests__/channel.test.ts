import { describe, expect, it } from 'vitest';
import { settleDraws, settleLinks, type Carrier, type Quantity, type Store } from '../core/channel';

/** A carrier of anything, as plain numbers: one store per quantity. */
function tank(stores: Record<string, Store>) {
  const books: Record<string, number> = {};
  const key = (quantity: Quantity) =>
    typeof quantity === 'string' ? quantity : `substance:${quantity.substance}`;
  const carrier: Carrier = {
    read: (quantity) => stores[key(quantity)],
    give: (quantity, amount, book, _dt, enthalpy = 0) => {
      if (stores.heat && typeof quantity !== 'string') stores.heat.amount += enthalpy;
      const store = stores[key(quantity)];
      store.amount += amount;
      if (Number.isFinite(store.capacity)) store.potential += amount / store.capacity;
      books[book] = (books[book] ?? 0) + amount;
    },
    take: (quantity, amount, book) => {
      const store = stores[key(quantity)];
      store.amount -= amount;
      books[book] = (books[book] ?? 0) - amount;
      // Matter leaves with what a unit of it holds here
      return typeof quantity === 'string' ? 0 : amount * (stores.heat?.potential ?? 0);
    },
    settle: () => {},
  };
  return { carrier, stores, books };
}

describe('links between carriers', () => {
  it('moves a quantity from the higher potential to the lower and loses none', () => {
    const hot = tank({ heat: { amount: 0, capacity: 2, potential: 400 } });
    const cold = tank({ heat: { amount: 0, capacity: 1, potential: 300 } });
    const [moved] = settleLinks(
      [{ quantity: 'heat', a: cold.carrier, b: hot.carrier, conductance: 0.5, book: 'conduction' }],
      1,
    );
    expect(moved).toBeGreaterThan(0);
    expect(cold.stores.heat.amount).toBeCloseTo(moved, 12);
    expect(hot.stores.heat.amount).toBeCloseTo(-moved, 12);
    expect(cold.books.conduction).toBeCloseTo(moved, 12);
    // Two carriers alone relax exactly: τ = 1 / (G (1/C₁ + 1/C₂))
    const gap = 100 * Math.exp(-0.5 * (1 / 2 + 1 / 1));
    expect(hot.stores.heat.potential - cold.stores.heat.potential).toBeCloseTo(gap, 9);
  });

  it('keeps the quantities apart: each is its own network', () => {
    const one = tank({
      heat: { amount: 0, capacity: 1, potential: 400 },
      charge: { amount: 0, capacity: 1e-6, potential: 0 },
    });
    const other = tank({
      heat: { amount: 0, capacity: 1, potential: 300 },
      charge: { amount: 0, capacity: Infinity, potential: 12 },
    });
    const [heat, charge] = settleLinks(
      [
        { quantity: 'heat', a: one.carrier, b: other.carrier, conductance: 0.1, book: 'heat' },
        { quantity: 'charge', a: one.carrier, b: other.carrier, conductance: 1, book: 'current' },
      ],
      1,
    );
    expect(heat).toBeLessThan(0);
    // A link far faster than the step leaves the carrier at the held potential
    expect(one.stores.charge.potential).toBeCloseTo(12, 6);
    expect(charge).toBeCloseTo(12e-6, 9);
  });

  it('leaves out a link whose end holds none of the quantity', () => {
    const body = tank({ heat: { amount: 0, capacity: 1, potential: 400 } });
    const node = tank({ charge: { amount: 0, capacity: 1, potential: 1 } });
    const moved = settleLinks(
      [{ quantity: 'heat', a: body.carrier, b: node.carrier, conductance: 1, book: 'heat' }],
      1,
    );
    expect(moved).toEqual([0]);
    expect(body.stores.heat.potential).toBe(400);
  });
});

describe('draws on carriers', () => {
  const oxygen: Quantity = { substance: 3 };
  const cell = (kg: number) =>
    tank({
      'substance:3': { amount: kg, capacity: 1, potential: 0 },
      heat: { amount: 0, capacity: Infinity, potential: 5 },
    });
  const taker = () =>
    tank({
      'substance:3': { amount: 0, capacity: 1, potential: 0 },
      heat: { amount: 0, capacity: Infinity, potential: 0 },
    });

  it('gives what is asked where there is enough, with the J it held', () => {
    const air = cell(1);
    const flame = taker();
    const [got] = settleDraws(
      [
        {
          quantity: oxygen,
          by: flame.carrier,
          from: [{ carrier: air.carrier, share: 1 }],
          wanted: 0.25,
          tier: 0,
          book: 'intake',
        },
      ],
      1,
    );
    expect(got.amount).toBe(0.25);
    expect(air.stores['substance:3'].amount).toBe(0.75);
    expect(flame.stores['substance:3'].amount).toBe(0.25);
    expect(flame.stores.heat.amount).toBeCloseTo(0.25 * 5, 12);
  });

  it('never gives more than is held: takers of one tier share alike', () => {
    const air = cell(1);
    const takers = [taker(), taker(), taker()];
    const got = settleDraws(
      takers.map((each, k) => ({
        quantity: oxygen,
        by: each.carrier,
        from: [{ carrier: air.carrier, share: 1 }],
        wanted: k + 1,
        tier: 0,
        book: 'intake',
      })),
      1,
    );
    expect(got.map((each) => each.amount)).toEqual([1 / 6, 2 / 6, 3 / 6]);
    expect(air.stores['substance:3'].amount).toBeCloseTo(0, 12);
  });

  it('serves a lower tier before a higher one', () => {
    const air = cell(1);
    const first = taker();
    const second = taker();
    const got = settleDraws(
      [
        {
          quantity: oxygen,
          by: second.carrier,
          from: [{ carrier: air.carrier, share: 1 }],
          wanted: 1,
          tier: 1,
          book: 'intake',
        },
        {
          quantity: oxygen,
          by: first.carrier,
          from: [{ carrier: air.carrier, share: 1 }],
          wanted: 0.8,
          tier: 0,
          book: 'intake',
        },
      ],
      1,
    );
    expect(got[1].amount).toBe(0.8);
    expect(got[0].amount).toBeCloseTo(0.2, 12);
  });

  it('lets what follows a draw happen only as far as the draw was served, and where', () => {
    // A flame asks two cells for oxygen; one has none. Its heat goes where the oxygen came from
    const full = cell(1);
    const empty = cell(0);
    const flame = taker();
    const [got] = settleDraws(
      [
        {
          quantity: oxygen,
          by: flame.carrier,
          from: [
            { carrier: full.carrier, share: 0.5 },
            { carrier: empty.carrier, share: 0.5 },
          ],
          wanted: 0.4,
          tier: 0,
          book: 'intake',
          follows: [{ quantity: 'heat', into: 'where-drawn', amount: 100, book: 'released' }],
        },
      ],
      1,
    );
    expect(got.amount).toBeCloseTo(0.2, 12);
    expect(full.books.released).toBeCloseTo(20, 12);
    expect(empty.books.released).toBeUndefined();
  });
});
