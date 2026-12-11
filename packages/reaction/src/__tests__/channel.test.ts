import { describe, expect, it } from 'vitest';
import { settleLinks, type Carrier, type Quantity, type Store } from '../core/channel';

/** A carrier of anything, as plain numbers: one store per quantity. */
function tank(stores: Record<string, Store>) {
  const books: Record<string, number> = {};
  const key = (quantity: Quantity) =>
    typeof quantity === 'string' ? quantity : `substance:${quantity.substance}`;
  const carrier: Carrier = {
    read: (quantity) => stores[key(quantity)],
    give: (quantity, amount, book) => {
      const store = stores[key(quantity)];
      store.amount += amount;
      if (Number.isFinite(store.capacity)) store.potential += amount / store.capacity;
      books[book] = (books[book] ?? 0) + amount;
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
