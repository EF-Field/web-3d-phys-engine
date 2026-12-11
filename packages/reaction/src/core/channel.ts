import { settleNetwork, type NetworkLink, type PotentialNetwork } from '../solver/network';

// What carriers pass between them goes through channels, and one settlement works them all
// out (the kb's design/reaction/structure.md): a law says what channel there is, never how
// much crossed.

/** A conserved quantity: heat, charge, or the mass of one substance (by index). */
export type Quantity = 'heat' | 'charge' | { substance: number };

/** What a carrier holds of one conserved quantity, as the settlement reads it. */
export interface Store {
  // J, C or kg
  amount: number;
  // What it takes to raise the potential by one: J/K, F. Infinity where the potential holds
  // whatever comes (a phase plateau, a fixed potential)
  capacity: number;
  // K, V or Pa
  potential: number;
}

/** Anything that holds conserved quantities: a body's layer, a cell, a node. */
export interface Carrier<Book extends string = string> {
  /** The carrier's store of a quantity as it stands; undefined where it holds none. */
  read(quantity: Quantity): Store | undefined;
  /** Take `amount` of a quantity (negative: give it up) over `dt` seconds, booked under `book`. */
  give(quantity: Quantity, amount: number, book: Book, dt: number): void;
  /** Bring what is derived from the quantities up to date, after a settlement. */
  settle(): void;
}

/** Two carriers a quantity flows between by the difference of their potentials. */
export interface Link<Book extends string = string> {
  quantity: Quantity;
  a: Carrier<Book>;
  b: Carrier<Book>;
  // Amount per second per unit of potential difference: W/K, S
  conductance: number;
  // The column of the carriers' books the flow goes under
  book: Book;
}

function quantityKey(quantity: Quantity): string {
  return typeof quantity === 'string' ? quantity : `substance:${quantity.substance}`;
}

/**
 * Settle every link at once over `dt` seconds; returns the amount that went into each link's
 * `a`. Links of one quantity are one network: carriers that are linked settle together, and a
 * link far faster than the step leaves its two carriers at one potential rather than swinging
 * past each other (`settleNetwork`).
 */
export function settleLinks<Book extends string>(
  links: readonly Link<Book>[],
  dt: number,
): number[] {
  const moved = links.map(() => 0);
  const byQuantity = new Map<string, number[]>();
  links.forEach((link, index) => {
    const key = quantityKey(link.quantity);
    const group = byQuantity.get(key);
    if (group) group.push(index);
    else byQuantity.set(key, [index]);
  });
  const touched = new Set<Carrier<Book>>();
  for (const group of byQuantity.values()) {
    const { quantity } = links[group[0]];
    const nodes = new Map<Carrier<Book>, number>();
    const stores: Store[] = [];
    const wires: NetworkLink[] = [];
    const wired: number[] = [];
    for (const index of group) {
      const link = links[index];
      const ends = [link.a, link.b].map((carrier) => {
        const known = nodes.get(carrier);
        if (known !== undefined) return known;
        const store = carrier.read(quantity);
        if (!store) return -1;
        nodes.set(carrier, stores.length);
        stores.push(store);
        return stores.length - 1;
      });
      if (ends[0] < 0 || ends[1] < 0) continue;
      wires.push({ a: ends[0], b: ends[1], conductance: link.conductance });
      wired.push(index);
    }
    if (wires.length === 0) continue;
    const network: PotentialNetwork = {
      amount: new Float64Array(stores.length),
      capacity: new Float64Array(stores.length),
      held: new Float64Array(stores.length).fill(NaN),
    };
    stores.forEach((store, node) => {
      if (Number.isFinite(store.capacity)) {
        network.capacity[node] = store.capacity;
        network.amount[node] = store.capacity * store.potential;
      } else {
        network.held[node] = store.potential;
      }
    });
    const { flow } = settleNetwork(network, wires, dt);
    wired.forEach((index, k) => {
      const amount = -flow[k] * dt;
      if (amount === 0) return;
      const link = links[index];
      link.a.give(quantity, amount, link.book, dt);
      link.b.give(quantity, -amount, link.book, dt);
      moved[index] = amount;
      touched.add(link.a);
      touched.add(link.b);
    });
  }
  for (const carrier of touched) carrier.settle();
  return moved;
}
