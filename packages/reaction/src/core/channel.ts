import {
  settleNetwork,
  type NetworkLink,
  type PotentialNetwork,
  type Settlement,
} from '../solver/network';

// What carriers pass between them goes through channels, and one settlement works them all
// out (the kb's design/reaction/structure.md): a law says what channel there is, never how
// much crossed.

/**
 * A conserved quantity: heat, charge, or the mass of one substance (by index). With a `phase`
 * it is that substance as far as the carrier holds it in that phase: what soaks into a
 * neighbour is a body's liquid water, not its ice.
 */
export type Quantity = 'heat' | 'charge' | { substance: number; phase?: number };

/** What a carrier holds of one conserved quantity, as the settlement reads it. */
export interface Store {
  // J, C or kg
  amount: number;
  // What it takes to raise the potential by one: J/K, F. Infinity where the potential holds
  // whatever comes (a phase plateau, a fixed potential)
  capacity: number;
  // K, V or Pa
  potential: number;
  // Where the capacity is infinite only within a range: how much comes in (`up`) or goes out
  // (`down`) before the potential moves, and the capacity past either end
  plateau?: Readonly<{ up: number; down: number; above: number; below: number }>;
}

/** Anything that holds conserved quantities: a body's layer, a cell, a node. */
export interface Carrier<Book extends string = string> {
  /** The carrier's store of a quantity as it stands; undefined where it holds none. */
  read(quantity: Quantity): Store | undefined;
  /**
   * Take in `amount` of a quantity (negative: give it up) over `dt` seconds, booked under
   * `book`. Matter comes with the J it holds (`enthalpy`), which the carrier adds to its own.
   */
  give(quantity: Quantity, amount: number, book: Book, dt: number, enthalpy?: number): void;
  /**
   * Hand over `amount` of a quantity it holds, booked under `book`; returns the J that left
   * with it (matter leaves as it is in the carrier; heat and charge carry none).
   */
  take(quantity: Quantity, amount: number, book: Book, dt: number): number;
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
  if (typeof quantity === 'string') return quantity;
  return `substance:${quantity.substance}:${quantity.phase ?? ''}`;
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
    const { flow } = settleOffPlateaus(network, stores, wires, dt);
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

/**
 * The network's settlement with no store taken past the end of its plateau at the plateau's
 * potential: one that more than fits comes to has the capacity it has past that end, as if it
 * had started that much short of it, and the network is settled again.
 */
function settleOffPlateaus(
  network: PotentialNetwork,
  stores: readonly Store[],
  wires: readonly NetworkLink[],
  dt: number,
): Settlement {
  const { amount, capacity, held } = network;
  const taken = new Float64Array(stores.length);
  for (;;) {
    const settled = settleNetwork(network, wires, dt);
    taken.fill(0);
    wires.forEach(({ a, b }, k) => {
      taken[a] -= settled.flow[k] * dt;
      taken[b] += settled.flow[k] * dt;
    });
    // Each store leaves its plateau at most once, so this comes to an end
    let left = false;
    stores.forEach(({ plateau, potential }, node) => {
      if (!plateau || Number.isNaN(held[node])) return;
      const up = taken[node] > plateau.up;
      if (!up && !(-taken[node] > plateau.down)) return;
      left = true;
      held[node] = NaN;
      capacity[node] = up ? plateau.above : plateau.below;
      amount[node] = capacity[node] * potential + (up ? -plateau.up : plateau.down);
    });
    if (!left) return settled;
  }
}

/** Something put into a carrier for good: a reaction's heat, its products, Joule heat. */
export interface Source<Book extends string = string> {
  quantity: Quantity;
  // Where it goes. Of a source that follows a draw, `'where-drawn'` is the carriers the draw
  // got its amount from, each by what it gave: a flame heats the air it took its oxygen from
  into: Carrier<Book> | 'where-drawn';
  // How much: over the step for a source on its own, per unit drawn for one that follows a draw
  amount: number;
  // J per unit that matter put in brings with it
  enthalpy?: number;
  book: Book;
}

/** A carrier asking others for an amount of a quantity they hold: no more than they have. */
export interface Draw<Book extends string = string> {
  quantity: Quantity;
  by: Carrier<Book>;
  // Whom it asks, and the share of what it wants it asks each for
  from: readonly { carrier: Carrier<Book>; share: number }[];
  wanted: number;
  // Who is served first where a carrier cannot serve all: lower tiers before higher, and
  // within a tier everyone by the same share of what they asked
  tier: number;
  book: Book;
  // What happens for each unit it gets: nothing of it for what it does not get
  follows?: readonly Source<Book>[];
}

/** What a draw got: in all, and from each carrier it asked. */
export interface Granted {
  amount: number;
  from: number[];
}

/**
 * Settle every draw at once over `dt` seconds. Each carrier asked serves the draws on it tier
 * by tier out of what it holds as the settlement starts, and never more; the sources that
 * follow a draw happen in the measure the draw was served.
 */
export function settleDraws<Book extends string>(
  draws: readonly Draw<Book>[],
  dt: number,
): Granted[] {
  // Per carrier and quantity: what is left to give, and who asks for how much
  const stocks = new Map<Carrier<Book>, Map<string, { left: number; asks: [number, number][] }>>();
  draws.forEach((draw, index) => {
    const key = quantityKey(draw.quantity);
    draw.from.forEach(({ carrier }, k) => {
      let held = stocks.get(carrier);
      if (!held) stocks.set(carrier, (held = new Map()));
      let stock = held.get(key);
      if (!stock) {
        const store = carrier.read(draw.quantity);
        held.set(key, (stock = { left: Math.max(0, store?.amount ?? 0), asks: [] }));
      }
      stock.asks.push([index, k]);
    });
  });
  const granted: Granted[] = draws.map((draw) => ({ amount: 0, from: draw.from.map(() => 0) }));
  const asked = (index: number, k: number) =>
    Math.max(0, draws[index].wanted * draws[index].from[k].share);
  for (const held of stocks.values()) {
    for (const stock of held.values()) {
      const tiers = [...new Set(stock.asks.map(([index]) => draws[index].tier))].sort(
        (x, y) => x - y,
      );
      for (const tier of tiers) {
        const asks = stock.asks.filter(([index]) => draws[index].tier === tier);
        const total = asks.reduce((sum, [index, k]) => sum + asked(index, k), 0);
        if (!(total > 0)) continue;
        const served = Math.min(1, stock.left / total);
        for (const [index, k] of asks) granted[index].from[k] = asked(index, k) * served;
        stock.left -= total * served;
      }
    }
  }
  const touched = new Set<Carrier<Book>>();
  draws.forEach((draw, index) => {
    const got = granted[index];
    draw.from.forEach(({ carrier }, k) => {
      const amount = got.from[k];
      if (!(amount > 0)) return;
      const carried = carrier.take(draw.quantity, amount, draw.book, dt);
      draw.by.give(draw.quantity, amount, draw.book, dt, carried);
      got.amount += amount;
      touched.add(carrier);
    });
    if (!(got.amount > 0)) return;
    touched.add(draw.by);
    for (const source of draw.follows ?? []) {
      const put = (carrier: Carrier<Book>, units: number) => {
        const amount = source.amount * units;
        carrier.give(source.quantity, amount, source.book, dt, (source.enthalpy ?? 0) * amount);
        touched.add(carrier);
      };
      if (source.into === 'where-drawn') {
        draw.from.forEach(({ carrier }, k) => {
          if (got.from[k] > 0) put(carrier, got.from[k]);
        });
      } else put(source.into, got.amount);
    }
  });
  for (const carrier of touched) carrier.settle();
  return granted;
}
