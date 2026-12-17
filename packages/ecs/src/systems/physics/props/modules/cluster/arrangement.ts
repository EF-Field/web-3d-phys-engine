import { radiusOf } from './PropCluster';

/**
 * Where a cluster's members sit in its ball: slots numbered by rank, each member in one, the
 * ranks of `n` members running from 0 to n − 1.
 */
export interface Arrangement {
  /** Where slot `k` of `n` filling `volume` lies in the ball's frame, into `out` at `at`. */
  slot(out: Float32Array, at: number, k: number, n: number, volume: number): void;
  /**
   * The members at `ranks` left a cluster whose others fill `volume`: says which of these go into
   * which slot now (`assign`), and takes the gone out of `members`. `slots`: where the slot of
   * each prop lies, three numbers a prop.
   */
  vacate(
    members: number[],
    ranks: number[],
    slots: Float32Array,
    volume: number,
    assign: (index: number, k: number, n: number) => void,
  ): void;
}

// The R2 sequence's steps (1 / g, 1 / g² for the plastic number g): the directions of a
// cluster's slots, any run of which covers the sphere evenly
const R2_U = 0.7548776662466927;
const R2_V = 0.5698402909980532;

// A cluster's slots: how far from an empty one, in slot spacings, a member drops into it; how
// much further out than it, in spacings, that member lies at least; and the ranks a shell
// counts as holding at least, where the ball is too small for shells
const NEIGHBOUR = 2.5;
const OUTWARD = 0.25;
const SHELL_LEAST = 16;
// The most dent and member pairs looked at to fill each dent by the nearest
const PAIRING_MOST = 4e6;
// How many ranks on from a slot the slots near it in direction lie: the steps of the R2 sequence
// that come back to within about two slots of where they started, among as many slots as a
// sphere of that many holds. The same for every slot, the sequence being a lattice
const ACROSS = (() => {
  const steps: number[] = [];
  for (let d = 1; d < 1 << 17; d++) {
    const u = (d * R2_U) % 1;
    const v = (d * R2_V) % 1;
    const down = 2 * Math.min(u, 1 - u);
    const round = 2 * Math.PI * Math.min(v, 1 - v);
    if ((down * down + round * round) * d <= 16 * Math.PI) steps.push(d);
  }
  return steps;
})();

/**
 * A ball filled from the inside out: slot `k` on the shell of the volume the members up to it
 * fill, in a direction spread evenly over the sphere with those before it (an R2 sequence: every
 * run of slots covers it evenly). Members sit in shells by when they came, the last outermost.
 *
 * What leaves it is filled in as what is drawn to a centre closes a hole in it: the nearest member
 * further out drops into an empty slot, the nearest beyond that into the one it left, and so on
 * out to the surface, where the members beside the hole slide in likewise until it lies among the
 * last slots, which go: the ball is whole again and as much smaller, no member having moved
 * further than to a slot near its own. A hole no member lies near is filled by the nearest of the
 * outermost left.
 */
export const SHELLS: Arrangement = {
  slot(out, at, k, n, volume) {
    const r = radiusOf(((k + 0.5) / n) * volume);
    const u = (0.5 + k * R2_U) % 1;
    const v = (0.5 + k * R2_V) % 1;
    const y = 1 - 2 * u;
    const across = Math.sqrt(Math.max(0, 1 - y * y));
    const turn = 2 * Math.PI * v;
    out[at] = r * across * Math.cos(turn);
    out[at + 1] = r * y;
    out[at + 2] = r * across * Math.sin(turn);
  },

  vacate(members, ranks, slot, volume, assign) {
    const total = members.length;
    const n = total - ranks.length;
    if (n > 0) {
      const gone = new Uint8Array(total);
      for (const k of ranks) gone[k] = 1;
      ranks.sort((a, b) => a - b);
      // How far apart neighbouring slots lie
      const spacing = Math.cbrt(volume / n);
      const near = (NEIGHBOUR * spacing) ** 2;
      // The holes no member lies near: rank, x, y, z of each
      const dents: number[] = [];
      for (let hole of ranks) {
        let t = members[hole] * 3;
        let x = slot[t];
        let y = slot[t + 1];
        let z = slot[t + 2];
        for (;;) {
          const r = Math.hypot(x, y, z);
          // Slots a shell at this radius holds: the next one out starts as many ranks on
          const shell = (4 * Math.PI * r * r) / (spacing * spacing);
          const beyond = (r + OUTWARD * spacing) ** 2;
          let next = -1;
          let nearest = near;
          // With none further out to drop in, the hole is at the surface: one beside it slides in
          let beside = -1;
          let nearestBeside = near;
          for (const d of ACROSS) {
            const k = hole + d;
            if (k >= total || d > 2 * shell + SHELL_LEAST) break;
            if (gone[k]) continue;
            const c = members[k] * 3;
            const cx = slot[c];
            const cy = slot[c + 1];
            const cz = slot[c + 2];
            const far = (cx - x) ** 2 + (cy - y) ** 2 + (cz - z) ** 2;
            if (cx * cx + cy * cy + cz * cz < beyond) {
              if (far < nearestBeside) {
                nearestBeside = far;
                beside = k;
              }
            } else if (far < nearest) {
              nearest = far;
              next = k;
            }
          }
          if (next < 0) next = beside;
          if (next < 0) break;
          const index = members[next];
          t = index * 3;
          x = slot[t];
          y = slot[t + 1];
          z = slot[t + 2];
          members[hole] = index;
          assign(index, hole, n);
          gone[hole] = 0;
          gone[next] = 1;
          hole = next;
        }
        if (hole < n) dents.push(hole, x, y, z);
      }
      const left: number[] = [];
      for (let k = n; k < total; k++) if (!gone[k]) left.push(k);
      // Each dent by the nearest of the outermost left, while there are few enough to look
      const paired = (dents.length / 4) * left.length <= PAIRING_MOST;
      for (let at = 0; at < dents.length; at += 4) {
        const hole = dents[at];
        let pick = left.length - 1;
        if (paired) {
          let nearest = Infinity;
          for (let i = 0; i < left.length; i++) {
            const c = members[left[i]] * 3;
            const far =
              (slot[c] - dents[at + 1]) ** 2 +
              (slot[c + 1] - dents[at + 2]) ** 2 +
              (slot[c + 2] - dents[at + 3]) ** 2;
            if (far < nearest) {
              nearest = far;
              pick = i;
            }
          }
        }
        const index = members[left[pick]];
        left[pick] = left[left.length - 1];
        left.pop();
        members[hole] = index;
        assign(index, hole, n);
      }
    }
    members.length = n;
  },
};
