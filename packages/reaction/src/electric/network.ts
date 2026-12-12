import { settleNetwork } from '../solver/network';
import type { ElectricContent } from './conductors';

/** Two nodes joined by matter that conducts. */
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

/**
 * Move charge through the network for `dt` seconds.
 *
 * A conductor's charge relaxes in C/G: nanoseconds for metal, well under a millisecond for a wet
 * stick. Conductors whose relaxation is negligible against the step join their ends into one
 * group at one potential, the limit the equations reach anyway; whatever field the group's
 * members held apart is released as heat in the members that held it. The groups then move
 * charge between each other implicitly (backward Euler), which is stable for any step: the
 * potentials solve (C/dt + L) V' = Q/dt + (what held neighbours drive in), L the Laplacian of
 * the conductors between groups (`settleNetwork`). Charge is then moved by the currents that solution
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

  // An arc is never stiff enough to join its ends: its heat must land in the arc
  const settled = settleNetwork(
    { amount: charge, capacity: capacitance, held },
    links,
    dt,
    edges.length,
  );

  // Each group comes to one potential: what field its members held apart is heat in them
  let before = 0;
  for (let i = 0; i < count; i++) {
    if (!Number.isNaN(held[i]) || !(capacitance[i] > 0)) continue;
    const given = settled.joined[i];
    before += (0.5 * (charge[i] + given) ** 2) / capacitance[i];
    if (given === 0) continue;
    const released = (0.5 * given * given) / capacitance[i];
    heat[i] += released;
    ledger.joule += released;
    if (!Number.isNaN(settled.held[i])) {
      ledger.sourceCharge += given;
      ledger.sourceWork += settled.held[i] * given;
    }
  }

  const currents = settled.flow;
  const crossing: number[] = [];
  const weights = new Float64Array(links.length);
  let weight = 0;
  let sourceWork = 0;
  for (let e = 0; e < links.length; e++) {
    const link = links[e];
    if (settled.group[link.a] === settled.group[link.b] || !(link.conductance > 0)) continue;
    crossing.push(e);
    const current = currents[e];
    weights[e] = current * (settled.potential[link.a] - settled.potential[link.b]);
    weight += weights[e];
    const moved = current * dt;
    if (!Number.isNaN(settled.held[link.a])) {
      ledger.sourceCharge += moved;
      sourceWork += settled.held[link.a] * moved;
    }
    if (!Number.isNaN(settled.held[link.b])) {
      ledger.sourceCharge -= moved;
      sourceWork -= settled.held[link.b] * moved;
    }
  }
  ledger.sourceWork += sourceWork;
  for (let i = 0; i < count; i++) {
    if (Number.isNaN(held[i])) charge[i] = settled.amount[i];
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
