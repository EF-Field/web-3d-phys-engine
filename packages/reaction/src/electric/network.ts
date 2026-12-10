import type { ElectricContent } from './conductors';

/** Two nodes joined by matter that conducts. */
// Relative residual the conductor solve stops at, and its iterations per node at most
const CONVERGED = 1e-14;
const MAX_SWEEPS = 8;

export interface ElectricEdge {
  a: number;
  b: number;
  // S
  conductance: number;
  // Share of the heat the edge makes that lands in `a`; the rest lands in `b`
  shareA: number;
}

/**
 * Two nodes facing each other across air. It conducts nothing until the field across it breaks
 * the air down; then an arc burns in it until its current is too weak to keep the channel hot.
 * `burning` is the gap's state and survives between steps: the caller keeps the gap.
 */
export interface ElectricGap {
  a: number;
  b: number;
  // m
  distance: number;
  burning: boolean;
}

/** C and J that crossed the network's boundary, and J the current turned into heat, since creation. */
export interface ElectricLedger {
  // Charge held nodes gave the free ones, and the work they did giving it
  sourceCharge: number;
  sourceWork: number;
  // Heat into the nodes: through conductors, and from arcs at their ends
  joule: number;
  arc: number;
  // Heat and light arcs gave the air
  arcToMedium: number;
}

/**
 * Nodes that hold charge (bodies, wet surface cells) and the conductors between them. A free
 * node's potential is its charge over its capacitance; a held node is kept at a potential by
 * something outside (the ground at 0 V, a skill's source) and gives or takes whatever charge
 * that needs.
 */
export interface ElectricNetwork {
  // C, of the free nodes
  charge: Float64Array;
  // F; every free node that conducts needs one
  capacitance: Float64Array;
  // V of a held node, NaN for a free one
  held: Float64Array;
  // J the current put into each node over the last step
  heat: Float64Array;
  ledger: ElectricLedger;
}

/** What the last step did, edge by edge: A from `a` to `b`, the arcs' heat to the air. */
export interface ElectricStep {
  current: Float64Array;
  // J each edge turned into heat; inside an equipotential group the heat is the members' (see
  // `ElectricNetwork.heat`) and the edge's is 0
  heat: Float64Array;
  gapCurrent: Float64Array;
  // J
  arcToMedium: number;
}

export function createNetwork(count: number): ElectricNetwork {
  return {
    charge: new Float64Array(count),
    capacitance: new Float64Array(count),
    held: new Float64Array(count).fill(NaN),
    heat: new Float64Array(count),
    ledger: { sourceCharge: 0, sourceWork: 0, joule: 0, arc: 0, arcToMedium: 0 },
  };
}

export function potential(network: ElectricNetwork, node: number): number {
  const held = network.held[node];
  if (!Number.isNaN(held)) return held;
  const capacitance = network.capacitance[node];
  return capacitance > 0 ? network.charge[node] / capacitance : 0;
}

/** J stored in the free nodes' fields. */
export function storedEnergy(network: ElectricNetwork): number {
  let energy = 0;
  for (let i = 0; i < network.charge.length; i++) {
    if (Number.isNaN(network.held[i]) && network.capacitance[i] > 0) {
      energy += (0.5 * network.charge[i] ** 2) / network.capacitance[i];
    }
  }
  return energy;
}

/**
 * Put a node under a source at `volts`. The source takes over the charge the node held and the
 * energy stored with it.
 */
export function hold(network: ElectricNetwork, node: number, volts: number): void {
  if (Number.isNaN(network.held[node])) {
    const charge = network.charge[node];
    const capacitance = network.capacitance[node];
    network.ledger.sourceCharge -= charge;
    network.ledger.sourceWork -= capacitance > 0 ? (0.5 * charge * charge) / capacitance : 0;
  }
  network.charge[node] = 0;
  network.held[node] = volts;
}

/**
 * Take a node off its source: it keeps the charge its capacitance holds at the source's
 * potential, and the field's energy with it. (Charging it cost the source twice that; the other
 * half was lost inside the source, not here.)
 */
export function release(network: ElectricNetwork, node: number): void {
  const volts = network.held[node];
  if (Number.isNaN(volts)) return;
  const charge = network.capacitance[node] * volts;
  network.held[node] = NaN;
  network.charge[node] = charge;
  network.ledger.sourceCharge += charge;
  network.ledger.sourceWork += 0.5 * charge * volts;
}

// G·dt/C past which a conductor's relaxation is over a hundred million times shorter than the
// step: its two ends are one conductor at one potential. Solving them apart would only feed
// round-off (the matrix's condition number is about this ratio)
const EQUIPOTENTIAL = 1e8;

/**
 * Move charge through the network for `dt` seconds.
 *
 * A conductor's charge relaxes in C/G: nanoseconds for metal, well under a millisecond for a wet
 * stick. Conductors whose relaxation is negligible against the step join their ends into one
 * group at one potential, the limit the equations reach anyway; whatever field the group's
 * members held apart is released as heat in the members that held it. The groups then move
 * charge between each other implicitly (backward Euler), which is stable for any step: the
 * potentials solve (C/dt + L) V' = Q/dt + (what held neighbours drive in), L the Laplacian of
 * the conductors between groups, by Cholesky. Charge is then moved by the currents that solution
 * gives, so it is conserved to the last bit whatever the solve's round-off.
 *
 * Heat is booked from energy, not from the currents: it is the work the sources did less what
 * the field stores more, which is what a discharge really dissipates whatever the resistance it
 * runs through, and keeps the books exact at any step. It is shared among the conductors and
 * arcs by G·ΔV², each conductor's share split between its two nodes.
 */
export function stepNetwork(
  network: ElectricNetwork,
  content: ElectricContent,
  edges: readonly ElectricEdge[],
  gaps: readonly ElectricGap[],
  dt: number,
): ElectricStep {
  const { charge, capacitance, held, heat, ledger } = network;
  const count = charge.length;
  heat.fill(0);
  const start = Float64Array.from(charge);
  const result: ElectricStep = {
    current: new Float64Array(edges.length),
    heat: new Float64Array(edges.length),
    gapCurrent: new Float64Array(gaps.length),
    arcToMedium: 0,
  };

  for (const gap of gaps) {
    const field = Math.abs(potential(network, gap.a) - potential(network, gap.b)) / gap.distance;
    if (field >= content.breakdownField) gap.burning = true;
  }
  const links: ElectricEdge[] = [...edges];
  for (const gap of gaps) {
    if (gap.burning) {
      links.push({ a: gap.a, b: gap.b, conductance: content.arcConductance, shareA: 0.5 });
    }
  }
  for (const link of links) {
    for (const node of [link.a, link.b]) {
      if (link.conductance > 0 && Number.isNaN(held[node]) && !(capacitance[node] > 0)) {
        throw new Error(`electric node ${node}: a free node that conducts needs a capacitance`);
      }
    }
  }

  // Groups of nodes at one potential. An arc is never stiff enough to join: its heat must land
  // in the arc
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i++) parent[i] = i;
  const find = (node: number): number => {
    while (parent[node] !== node) node = parent[node] = parent[parent[node]];
    return node;
  };
  const groupHeld = Float64Array.from(held);
  for (let e = 0; e < edges.length; e++) {
    const { a, b, conductance } = edges[e];
    const smaller = Math.min(
      Number.isNaN(held[a]) ? capacitance[a] : Infinity,
      Number.isNaN(held[b]) ? capacitance[b] : Infinity,
    );
    if (!(conductance * dt >= EQUIPOTENTIAL * smaller)) continue;
    const ra = find(a);
    const rb = find(b);
    // Two sources shorted together stay apart: the conductor between them carries the current
    if (ra === rb || (!Number.isNaN(groupHeld[ra]) && !Number.isNaN(groupHeld[rb]))) continue;
    parent[rb] = ra;
    if (Number.isNaN(groupHeld[ra])) groupHeld[ra] = groupHeld[rb];
  }
  const groupCharge = new Float64Array(count);
  const groupCapacitance = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    if (!Number.isNaN(held[i])) continue;
    const root = find(i);
    groupCharge[root] += charge[i];
    groupCapacitance[root] += capacitance[i];
  }

  // Each group comes to one potential: a held group to its source's
  for (let i = 0; i < count; i++) {
    if (!Number.isNaN(held[i]) || !(capacitance[i] > 0)) continue;
    const root = find(i);
    const volts = Number.isNaN(groupHeld[root])
      ? groupCharge[root] / groupCapacitance[root]
      : groupHeld[root];
    const given = capacitance[i] * volts - charge[i];
    if (given === 0) continue;
    const released = (0.5 * given * given) / capacitance[i];
    heat[i] += released;
    ledger.joule += released;
    if (!Number.isNaN(groupHeld[root])) {
      ledger.sourceCharge += given;
      ledger.sourceWork += volts * given;
    }
    charge[i] += given;
  }

  // Between groups: implicit
  const slot = new Int32Array(count).fill(-1);
  const groupVolts = new Float64Array(count);
  let free = 0;
  for (let i = 0; i < count; i++) {
    const root = find(i);
    if (root !== i) continue;
    if (Number.isNaN(groupHeld[i])) {
      groupVolts[i] = groupCapacitance[i] > 0 ? groupCharge[i] / groupCapacitance[i] : 0;
    } else {
      groupVolts[i] = groupHeld[i];
    }
  }
  const crossing: number[] = [];
  for (let e = 0; e < links.length; e++) {
    const link = links[e];
    const ra = find(link.a);
    const rb = find(link.b);
    if (ra === rb || !(link.conductance > 0)) continue;
    crossing.push(e);
    for (const root of [ra, rb]) {
      if (slot[root] < 0 && Number.isNaN(groupHeld[root])) slot[root] = free++;
    }
  }
  const before = storedEnergy(network);
  if (free > 0) {
    // (C/dt + L)·V' = Q/dt + what the held neighbours drive: the diagonal, and one
    // off-diagonal entry per conductor between two free groups
    const diagonal = new Float64Array(free);
    const rhs = new Float64Array(free);
    const guess = new Float64Array(free);
    const pairs: number[] = [];
    const between: number[] = [];
    for (let root = 0; root < count; root++) {
      const k = slot[root];
      if (k < 0) continue;
      diagonal[k] = groupCapacitance[root] / dt;
      rhs[k] = groupCharge[root] / dt;
      guess[k] = groupVolts[root];
    }
    for (const e of crossing) {
      const g = links[e].conductance;
      const ra = find(links[e].a);
      const rb = find(links[e].b);
      const ka = slot[ra];
      const kb = slot[rb];
      if (ka >= 0) diagonal[ka] += g;
      if (kb >= 0) diagonal[kb] += g;
      if (ka >= 0 && kb >= 0) {
        pairs.push(ka, kb);
        between.push(g);
      } else if (ka >= 0) {
        rhs[ka] += g * groupVolts[rb];
      } else if (kb >= 0) {
        rhs[kb] += g * groupVolts[ra];
      }
    }
    solveConductors(diagonal, pairs, between, rhs, guess);
    for (let root = 0; root < count; root++) {
      if (slot[root] >= 0) groupVolts[root] = guess[slot[root]];
    }
  }

  const currents = new Float64Array(links.length);
  const weights = new Float64Array(links.length);
  let weight = 0;
  let sourceWork = 0;
  for (const e of crossing) {
    const link = links[e];
    const ra = find(link.a);
    const rb = find(link.b);
    const drop = groupVolts[ra] - groupVolts[rb];
    const current = link.conductance * drop;
    currents[e] = current;
    weights[e] = current * drop;
    weight += weights[e];
    const moved = current * dt;
    if (Number.isNaN(groupHeld[ra])) {
      groupCharge[ra] -= moved;
    } else {
      ledger.sourceCharge += moved;
      sourceWork += groupHeld[ra] * moved;
    }
    if (Number.isNaN(groupHeld[rb])) {
      groupCharge[rb] += moved;
    } else {
      ledger.sourceCharge -= moved;
      sourceWork -= groupHeld[rb] * moved;
    }
  }
  ledger.sourceWork += sourceWork;
  for (let i = 0; i < count; i++) {
    if (!Number.isNaN(held[i])) continue;
    const root = find(i);
    if (slot[root] >= 0) charge[i] = (groupCharge[root] * capacitance[i]) / groupCapacitance[root];
  }

  const dissipated = sourceWork - (storedEnergy(network) - before);
  for (const e of crossing) {
    if (!(weights[e] > 0)) continue;
    const link = links[e];
    const share = (dissipated * weights[e]) / weight;
    const isArc = e >= edges.length;
    const intoNodes = isArc ? share * content.electrodeShare : share;
    heat[link.a] += intoNodes * link.shareA;
    heat[link.b] += intoNodes * (1 - link.shareA);
    if (isArc) {
      ledger.arc += intoNodes;
      ledger.arcToMedium += share - intoNodes;
      result.arcToMedium += share - intoNodes;
    } else {
      ledger.joule += intoNodes;
      result.heat[e] = intoNodes;
    }
  }

  groupCurrents(network, edges, links, crossing, currents, start, find, dt);
  result.current.set(currents.subarray(0, edges.length));
  let arc = edges.length;
  for (let g = 0; g < gaps.length; g++) {
    const gap = gaps[g];
    if (!gap.burning) continue;
    const current = currents[arc++];
    result.gapCurrent[g] = current;
    if (Math.abs(current) < content.arcCurrent) gap.burning = false;
  }
  return result;
}

/**
 * Currents through the conductors inside the groups. A group's potential is one, so they do not
 * follow from it: they are what carries the charge each member gained over the step that did
 * not come in from outside the group. With the group's internal Laplacian L, the potentials
 * that drive them solve L φ = −(that inflow), relative to one member (the held one, if any).
 */
function groupCurrents(
  network: ElectricNetwork,
  edges: readonly ElectricEdge[],
  links: readonly ElectricEdge[],
  crossing: readonly number[],
  currents: Float64Array,
  start: Float64Array,
  find: (node: number) => number,
  dt: number,
): void {
  const { charge, held } = network;
  const inner = new Map<number, number[]>();
  for (let e = 0; e < edges.length; e++) {
    const { a, b, conductance } = edges[e];
    const root = find(a);
    if (!(conductance > 0) || root !== find(b)) continue;
    const list = inner.get(root);
    if (list) list.push(e);
    else inner.set(root, [e]);
  }
  if (inner.size === 0) return;
  // C/s each node took in through the conductors inside its group
  const inflow = new Float64Array(charge.length);
  for (let i = 0; i < charge.length; i++) {
    if (Number.isNaN(held[i])) inflow[i] = (charge[i] - start[i]) / dt;
  }
  for (const e of crossing) {
    inflow[links[e].a] += currents[e];
    inflow[links[e].b] -= currents[e];
  }
  for (const list of inner.values()) {
    const members = new Set<number>();
    for (const e of list) members.add(edges[e].a).add(edges[e].b);
    let reference = -1;
    for (const node of members) if (!Number.isNaN(held[node])) reference = node;
    if (reference < 0) reference = members.values().next().value!;
    const slot = new Map<number, number>();
    for (const node of members) if (node !== reference) slot.set(node, slot.size);
    const n = slot.size;
    const matrix = new Float64Array(n * n);
    const rhs = new Float64Array(n);
    for (const [node, k] of slot) rhs[k] = -inflow[node];
    for (const e of list) {
      const { a, b, conductance: g } = edges[e];
      const ka = slot.get(a) ?? -1;
      const kb = slot.get(b) ?? -1;
      if (ka >= 0) matrix[ka * n + ka] += g;
      if (kb >= 0) matrix[kb * n + kb] += g;
      if (ka >= 0 && kb >= 0) {
        matrix[ka * n + kb] -= g;
        matrix[kb * n + ka] -= g;
      }
    }
    solveCholesky(matrix, rhs, n);
    const at = (node: number) => (node === reference ? 0 : rhs[slot.get(node)!]);
    for (const e of list) currents[e] = edges[e].conductance * (at(edges[e].a) - at(edges[e].b));
  }
}

/**
 * Solves A·x = rhs for the conductor matrix A (`diagonal`, and −`between[e]` at the pair
 * `pairs[2e]`, `pairs[2e+1]`, both ways), starting from `x`: conjugate gradients, preconditioned
 * by the diagonal. A is symmetric, positive definite and sparse (a node has a handful of
 * conductors), so the work is the conductors times the iterations, where a factorisation's is
 * the cube of the nodes: a wet floor is hundreds of nodes. A network at rest starts solved and
 * takes no iteration.
 */
function solveConductors(
  diagonal: Float64Array,
  pairs: readonly number[],
  between: readonly number[],
  rhs: Float64Array,
  x: Float64Array,
): void {
  const n = diagonal.length;
  const apply = (v: Float64Array, out: Float64Array): void => {
    for (let i = 0; i < n; i++) out[i] = diagonal[i] * v[i];
    for (let e = 0; e < between.length; e++) {
      const a = pairs[2 * e];
      const b = pairs[2 * e + 1];
      out[a] -= between[e] * v[b];
      out[b] -= between[e] * v[a];
    }
  };
  const residual = new Float64Array(n);
  const direction = new Float64Array(n);
  const scaled = new Float64Array(n);
  const applied = new Float64Array(n);
  apply(x, applied);
  let scale = 0;
  let size = 0;
  let rz = 0;
  for (let i = 0; i < n; i++) {
    residual[i] = rhs[i] - applied[i];
    scaled[i] = residual[i] / diagonal[i];
    direction[i] = scaled[i];
    rz += residual[i] * scaled[i];
    scale += rhs[i] * rhs[i] + applied[i] * applied[i];
    size += residual[i] * residual[i];
  }
  // To the last bits of what the right-hand side is known to
  const tolerance = CONVERGED * CONVERGED * scale;
  for (let iteration = 0; iteration < MAX_SWEEPS * n && size > tolerance; iteration++) {
    apply(direction, applied);
    let curvature = 0;
    for (let i = 0; i < n; i++) curvature += direction[i] * applied[i];
    if (!(curvature > 0)) throw new Error('electric network: matrix is not positive definite');
    const along = rz / curvature;
    let next = 0;
    size = 0;
    for (let i = 0; i < n; i++) {
      x[i] += along * direction[i];
      residual[i] -= along * applied[i];
      scaled[i] = residual[i] / diagonal[i];
      next += residual[i] * scaled[i];
      size += residual[i] * residual[i];
    }
    const turn = next / rz;
    rz = next;
    for (let i = 0; i < n; i++) direction[i] = scaled[i] + turn * direction[i];
  }
}

/** Solves `matrix · x = rhs` in place (x into `rhs`) for a symmetric positive definite matrix. */
function solveCholesky(matrix: Float64Array, rhs: Float64Array, n: number): void {
  for (let j = 0; j < n; j++) {
    let diagonal = matrix[j * n + j];
    for (let k = 0; k < j; k++) diagonal -= matrix[j * n + k] ** 2;
    if (!(diagonal > 0)) throw new Error('electric network: matrix is not positive definite');
    const root = Math.sqrt(diagonal);
    matrix[j * n + j] = root;
    for (let i = j + 1; i < n; i++) {
      let sum = matrix[i * n + j];
      for (let k = 0; k < j; k++) sum -= matrix[i * n + k] * matrix[j * n + k];
      matrix[i * n + j] = sum / root;
    }
  }
  for (let i = 0; i < n; i++) {
    let sum = rhs[i];
    for (let k = 0; k < i; k++) sum -= matrix[i * n + k] * rhs[k];
    rhs[i] = sum / matrix[i * n + i];
  }
  for (let i = n - 1; i >= 0; i--) {
    let sum = rhs[i];
    for (let k = i + 1; k < n; k++) sum -= matrix[k * n + i] * rhs[k];
    rhs[i] = sum / matrix[i * n + i];
  }
}
