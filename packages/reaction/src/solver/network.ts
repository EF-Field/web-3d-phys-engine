/**
 * Carriers that each hold an amount of one conserved quantity (charge, heat) and the links it
 * moves through. A free node's potential is its amount over its capacity; a held node is kept
 * at a potential by something outside and gives or takes whatever amount that needs.
 */
export interface PotentialNetwork {
  amount: Float64Array;
  // Amount per unit of potential; every free node that conducts needs one
  capacity: Float64Array;
  // Potential of a held node, NaN for a free one
  held: Float64Array;
}

/** Two nodes the quantity moves between, in proportion to the difference of their potentials. */
export interface NetworkLink {
  a: number;
  b: number;
  // Amount per second per unit of potential difference
  conductance: number;
}

/** What a step does to a network. Nothing in the network is changed by working it out. */
export interface Settlement {
  // What each free node holds after the step
  amount: Float64Array;
  // The potential each node ends at
  potential: Float64Array;
  // Nodes with the same group are one conductor at one potential over this step
  group: Int32Array;
  // The potential a node's group is held at, NaN for a free group
  held: Float64Array;
  // What each free node took coming to its group's potential, before anything moved between
  // groups
  joined: Float64Array;
  // Amount per second through each link from `a` to `b`
  flow: Float64Array;
}

// conductance·dt/capacity past which a link's relaxation is over a hundred million times
// shorter than the step: its two ends are one conductor at one potential. Solving them apart
// would only feed round-off (the matrix's condition number is about this ratio)
const ONE_POTENTIAL = 1e8;
// Relative residual the solve stops at, and its iterations per node at most
const CONVERGED = 1e-14;
const MAX_SWEEPS = 8;

/**
 * Move the quantity through the network for `dt` seconds.
 *
 * A link relaxes the difference between its ends in capacity/conductance. Links whose
 * relaxation is negligible against the step join their ends into one group at one potential,
 * the limit the equations reach anyway. Two groups that exchange only with each other take the
 * exact solution of their relaxation, whatever the step. More exchange implicitly (backward
 * Euler), which is stable for any step: the potentials solve (C/dt + L) V' = Q/dt + (what held
 * neighbours drive in), L the Laplacian of the links between groups. The amounts are then moved
 * by the flows that solution gives, so the quantity is conserved to the last bit whatever the
 * solve's round-off.
 *
 * Only the first `joinable` links may join their ends.
 */
export function settleNetwork(
  network: PotentialNetwork,
  links: readonly NetworkLink[],
  dt: number,
  joinable = links.length,
): Settlement {
  const { capacity, held } = network;
  const count = network.amount.length;
  const amount = Float64Array.from(network.amount);
  const joined = new Float64Array(count);

  const parent = new Int32Array(count);
  for (let i = 0; i < count; i++) parent[i] = i;
  const find = (node: number): number => {
    while (parent[node] !== node) node = parent[node] = parent[parent[node]];
    return node;
  };
  const groupHeld = Float64Array.from(held);
  for (let e = 0; e < joinable; e++) {
    const { a, b, conductance } = links[e];
    const smaller = Math.min(
      Number.isNaN(held[a]) ? capacity[a] : Infinity,
      Number.isNaN(held[b]) ? capacity[b] : Infinity,
    );
    if (!(conductance * dt >= ONE_POTENTIAL * smaller)) continue;
    const ra = find(a);
    const rb = find(b);
    // Two sources shorted together stay apart: the link between them carries the flow
    if (ra === rb || (!Number.isNaN(groupHeld[ra]) && !Number.isNaN(groupHeld[rb]))) continue;
    parent[rb] = ra;
    if (Number.isNaN(groupHeld[ra])) groupHeld[ra] = groupHeld[rb];
  }
  const groupAmount = new Float64Array(count);
  const groupCapacity = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    if (!Number.isNaN(held[i])) continue;
    const root = find(i);
    groupAmount[root] += amount[i];
    groupCapacity[root] += capacity[i];
  }

  // Each group comes to one potential: a held group to its source's
  for (let i = 0; i < count; i++) {
    if (!Number.isNaN(held[i]) || !(capacity[i] > 0)) continue;
    const root = find(i);
    const level = Number.isNaN(groupHeld[root])
      ? groupAmount[root] / groupCapacity[root]
      : groupHeld[root];
    joined[i] = capacity[i] * level - amount[i];
    amount[i] += joined[i];
  }

  // Between groups: implicit
  const slot = new Int32Array(count).fill(-1);
  const level = new Float64Array(count);
  let free = 0;
  for (let i = 0; i < count; i++) {
    if (find(i) !== i) continue;
    if (Number.isNaN(groupHeld[i])) {
      level[i] = groupCapacity[i] > 0 ? groupAmount[i] / groupCapacity[i] : 0;
    } else {
      level[i] = groupHeld[i];
    }
  }
  const crossing: number[] = [];
  // Groups that exchange with each other, directly or through others
  const cluster = new Int32Array(count);
  for (let i = 0; i < count; i++) cluster[i] = i;
  const clusterOf = (root: number): number => {
    while (cluster[root] !== root) root = cluster[root] = cluster[cluster[root]];
    return root;
  };
  for (let e = 0; e < links.length; e++) {
    const link = links[e];
    const ra = find(link.a);
    const rb = find(link.b);
    if (ra === rb || !(link.conductance > 0)) continue;
    crossing.push(e);
    cluster[clusterOf(rb)] = clusterOf(ra);
  }
  const groups = new Int32Array(count);
  const joining = new Float64Array(count);
  for (let i = 0; i < count; i++) if (find(i) === i) groups[clusterOf(i)]++;
  for (const e of crossing) joining[clusterOf(find(links[e].a))] += links[e].conductance;
  // Two groups alone relax toward each other, and that has an exact solution: `pace` is the
  // share of the step's first flow that the mean flow over the step is. More than two are
  // stepped implicitly together
  const pace = new Float64Array(count).fill(1);
  for (const e of crossing) {
    const ra = find(links[e].a);
    const rb = find(links[e].b);
    const at = clusterOf(ra);
    if (groups[at] !== 2) {
      for (const root of [ra, rb]) {
        if (slot[root] < 0 && Number.isNaN(groupHeld[root])) slot[root] = free++;
      }
      continue;
    }
    const stiffness =
      (Number.isNaN(groupHeld[ra]) ? 1 / groupCapacity[ra] : 0) +
      (Number.isNaN(groupHeld[rb]) ? 1 / groupCapacity[rb] : 0);
    const spans = joining[at] * stiffness * dt;
    pace[at] = spans > 0 ? -Math.expm1(-spans) / spans : 1;
  }
  if (free > 0) {
    // The diagonal, and one off-diagonal entry per link between two free groups
    const diagonal = new Float64Array(free);
    const rhs = new Float64Array(free);
    const guess = new Float64Array(free);
    const pairs: number[] = [];
    const between: number[] = [];
    for (let root = 0; root < count; root++) {
      const k = slot[root];
      if (k < 0) continue;
      diagonal[k] = groupCapacity[root] / dt;
      rhs[k] = groupAmount[root] / dt;
      guess[k] = level[root];
    }
    for (const e of crossing) {
      const g = links[e].conductance;
      const ra = find(links[e].a);
      const rb = find(links[e].b);
      if (groups[clusterOf(ra)] === 2) continue;
      const ka = slot[ra];
      const kb = slot[rb];
      if (ka >= 0) diagonal[ka] += g;
      if (kb >= 0) diagonal[kb] += g;
      if (ka >= 0 && kb >= 0) {
        pairs.push(ka, kb);
        between.push(g);
      } else if (ka >= 0) {
        rhs[ka] += g * level[rb];
      } else if (kb >= 0) {
        rhs[kb] += g * level[ra];
      }
    }
    solveLinks(diagonal, pairs, between, rhs, guess);
    for (let root = 0; root < count; root++) {
      if (slot[root] >= 0) level[root] = guess[slot[root]];
    }
  }

  const flow = new Float64Array(links.length);
  for (const e of crossing) {
    const ra = find(links[e].a);
    const rb = find(links[e].b);
    flow[e] = links[e].conductance * (level[ra] - level[rb]) * pace[clusterOf(ra)];
    const moved = flow[e] * dt;
    if (Number.isNaN(groupHeld[ra])) groupAmount[ra] -= moved;
    if (Number.isNaN(groupHeld[rb])) groupAmount[rb] += moved;
  }
  const group = new Int32Array(count);
  const potential = new Float64Array(count);
  const heldAt = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const root = find(i);
    group[i] = root;
    potential[i] = level[root];
    heldAt[i] = groupHeld[root];
    if (Number.isNaN(held[i]) && Number.isNaN(groupHeld[root]) && groupCapacity[root] > 0) {
      potential[i] = groupAmount[root] / groupCapacity[root];
      amount[i] = (groupAmount[root] * capacity[i]) / groupCapacity[root];
    }
  }

  flowsInsideGroups(network, links, joinable, crossing, flow, amount, group, dt);
  return { amount, potential, group, held: heldAt, joined, flow };
}

/**
 * Flows through the links inside the groups. A group's potential is one, so they do not follow
 * from it: they are what carries the amount each member gained over the step that did not come
 * in from outside the group. With the group's internal Laplacian L, the potentials that drive
 * them solve L φ = −(that inflow), relative to one member (the held one, if any).
 */
function flowsInsideGroups(
  network: PotentialNetwork,
  links: readonly NetworkLink[],
  joinable: number,
  crossing: readonly number[],
  flow: Float64Array,
  after: Float64Array,
  group: Int32Array,
  dt: number,
): void {
  const { held } = network;
  const inner = new Map<number, number[]>();
  for (let e = 0; e < joinable; e++) {
    const { a, b, conductance } = links[e];
    const root = group[a];
    if (!(conductance > 0) || root !== group[b]) continue;
    const list = inner.get(root);
    if (list) list.push(e);
    else inner.set(root, [e]);
  }
  if (inner.size === 0) return;
  // Amount per second each node took in through the links inside its group
  const inflow = new Float64Array(after.length);
  for (let i = 0; i < after.length; i++) {
    if (Number.isNaN(held[i])) inflow[i] = (after[i] - network.amount[i]) / dt;
  }
  for (const e of crossing) {
    inflow[links[e].a] += flow[e];
    inflow[links[e].b] -= flow[e];
  }
  for (const list of inner.values()) {
    const members = new Set<number>();
    for (const e of list) members.add(links[e].a).add(links[e].b);
    let reference = -1;
    for (const node of members) if (!Number.isNaN(held[node])) reference = node;
    if (reference < 0) reference = members.values().next().value!;
    const slot = new Map<number, number>();
    for (const node of members) if (node !== reference) slot.set(node, slot.size);
    const n = slot.size;
    const diagonal = new Float64Array(n);
    const rhs = new Float64Array(n);
    const levels = new Float64Array(n);
    const pairs: number[] = [];
    const between: number[] = [];
    for (const [node, k] of slot) rhs[k] = -inflow[node];
    for (const e of list) {
      const { a, b, conductance: g } = links[e];
      const ka = slot.get(a) ?? -1;
      const kb = slot.get(b) ?? -1;
      if (ka >= 0) diagonal[ka] += g;
      if (kb >= 0) diagonal[kb] += g;
      if (ka >= 0 && kb >= 0) {
        pairs.push(ka, kb);
        between.push(g);
      }
    }
    solveLinks(diagonal, pairs, between, rhs, levels);
    const at = (node: number) => (node === reference ? 0 : levels[slot.get(node)!]);
    for (const e of list) flow[e] = links[e].conductance * (at(links[e].a) - at(links[e].b));
  }
}

/**
 * Solves A·x = rhs for the link matrix A (`diagonal`, and −`between[e]` at the pair
 * `pairs[2e]`, `pairs[2e+1]`, both ways), starting from `x`: conjugate gradients, preconditioned
 * by the diagonal. A is symmetric, positive definite and sparse (a node has a handful of
 * links), so the work is the links times the iterations, where a factorisation's is the cube of
 * the nodes: a wet floor is hundreds of nodes. A network at rest starts solved and takes no
 * iteration.
 */
function solveLinks(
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
    if (!(curvature > 0)) throw new Error('potential network: matrix is not positive definite');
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
