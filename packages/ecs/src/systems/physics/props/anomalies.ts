import { Physics } from '@physics';
import type { AirFlowGrid } from '../airFlow';
import type { PropWorld } from './PropWorld';
import { flowViews, type PropInput, PropState, ROW_FLOATS } from './protocol';

/**
 * Something a call of the prop simulation found wrong, or so sudden it is worth a look: what it
 * is, how many it touched and what it was like then. `call` numbers the calls.
 */
export interface PropAnomaly {
  kind:
    | 'flowNonFinite'
    | 'flowSupersonic'
    | 'flowLost'
    | 'flowBack'
    | 'flowResized'
    | 'flowThin'
    | 'poseNonFinite'
    | 'poseFar'
    | 'frozenInFlight'
    | 'asleepAloft'
    | 'pileDrop'
    | 'retiredBurst';
  call: number;
  field?: number;
  count: number;
  detail: Record<string, unknown>;
}

// A cell holding less than this share of the ambient air's density is all but a vacuum
const THIN = 0.01;
// World units from the origin past which a prop has flown off the scene
const FAR = 1e5;
// A pile that loses this share of what it held, and at least DROP_MIN props, in one call
const DROP_SHARE = 0.25;
const DROP_MIN = 50;

const STATE_NAMES = Object.fromEntries(Object.entries(PropState).map(([k, v]) => [v, k]));

// Calls a flying or moving prop's position must stay exactly where it is to count as frozen
const FROZEN_CALLS = 30;
// Metres below a sleeping body within which it lies on something static
const ALOFT = 0.3;
const DOWN: [number, number, number] = [0, -1, 0];

// What a field looked like at the end of the last call
interface Track {
  states: Uint8Array;
  position: Float32Array;
  still: Uint16Array;
  aloft: Uint8Array;
  piled: number;
}

/**
 * The prop simulation's self-checks, run once a call in the worker after the world stepped and
 * the states were written: the air it was handed, the poses it wrote, what left the piles and
 * what hangs in the air. Their findings go back in the call's output for the main thread to
 * report (PropAnomalyLog).
 */
// m/s: a face of the flow counted fast; and how many calls of the flow a report carries
const FAST = 10;
const HISTORY = 24;

/** The flow at a call: its fastest face and where, its root mean square and faces past FAST. */
interface FlowMoment {
  call: number;
  dt: number;
  peak: number;
  at: number[] | undefined;
  rms: number;
  fast: number;
}

export class PropWatch {
  private calls = 0;
  private hadFlow = false;
  private flowSize = '';
  private thin = false;
  // The flow of the last calls, oldest first: whether a blow-up grew in one place or everywhere
  private readonly history: FlowMoment[] = [];
  private readonly tracks = new Map<number, Track>();

  check(input: PropInput, world: PropWorld): PropAnomaly[] {
    const call = ++this.calls;
    const found: PropAnomaly[] = [];
    const context = { dt: input.dt, grid: gridOf(input) };
    this.checkFlow(input, call, context, found);
    const retired = new Map<number, number>();
    for (const command of input.commands) {
      if (command.kind === 'retire') {
        retired.set(command.field, (retired.get(command.field) ?? 0) + 1);
      }
    }
    for (const field of world.fields.values()) {
      const { rows, states, props } = field;
      const count = props.length;
      let track = this.tracks.get(field.id);
      if (!track) {
        track = {
          states: states.slice(),
          position: new Float32Array(count * 3),
          still: new Uint16Array(count),
          aloft: new Uint8Array(count),
          piled: field.pile?.size ?? 0,
        };
        this.tracks.set(field.id, track);
      }
      let nonFinite = 0;
      let far = 0;
      let first: Record<string, unknown> | undefined;
      let frozen = 0;
      let firstFrozen: Record<string, unknown> | undefined;
      let aloft = 0;
      let firstAloft: Record<string, unknown> | undefined;
      // What left the piles this call: where it lay, and where it is now
      let left = 0;
      const low = [Infinity, Infinity, Infinity];
      const high = [-Infinity, -Infinity, -Infinity];
      const into: Record<string, number> = {};
      for (let index = 0; index < count; index++) {
        const state = states[index];
        const was = track.states[index];
        track.states[index] = state;
        if (props[index].dormant) {
          track.still[index] = 0;
          track.aloft[index] = 0;
          continue;
        }
        const at = index * ROW_FLOATS;
        let bad = false;
        for (let k = 0; k < ROW_FLOATS; k++) if (!Number.isFinite(rows[at + k])) bad = true;
        // The translation is the last column of the three rows
        const x = rows[at + 3];
        const y = rows[at + 7];
        const z = rows[at + 11];
        const o = index * 3;
        const off = !bad && (Math.abs(x) > FAR || Math.abs(y) > FAR || Math.abs(z) > FAR);
        if (bad) nonFinite++;
        if (off) far++;
        if ((bad || off) && !first) {
          first = {
            index,
            state: STATE_NAMES[state],
            body: field.bodies[index] !== undefined,
            row: Array.from(rows.subarray(at, at + ROW_FLOATS)),
          };
        }
        if (was === PropState.PILED && state !== PropState.PILED) {
          left++;
          into[STATE_NAMES[state]] = (into[STATE_NAMES[state]] ?? 0) + 1;
          const p = track.position;
          for (let k = 0; k < 3; k++) {
            low[k] = Math.min(low[k], p[o + k]);
            high[k] = Math.max(high[k], p[o + k]);
          }
        }
        const moving = state === PropState.FLYING || state === PropState.MOVING;
        const same =
          track.position[o] === x && track.position[o + 1] === y && track.position[o + 2] === z;
        track.still[index] = moving && same ? Math.min(track.still[index] + 1, 65535) : 0;
        if (track.still[index] === FROZEN_CALLS) {
          frozen++;
          firstFrozen ??= { index, state: STATE_NAMES[state], at: [x, y, z] };
        }
        let hangs = false;
        if (state === PropState.ASLEEP) {
          const body = field.bodies[index];
          hangs = !!body && !world.castGround([x, y, z], DOWN, ALOFT * field.unit);
        }
        if (hangs && !track.aloft[index]) {
          aloft++;
          firstAloft ??= { index, at: [x, y, z] };
        }
        track.aloft[index] = hangs ? 1 : 0;
        track.position[o] = x;
        track.position[o + 1] = y;
        track.position[o + 2] = z;
      }
      const id = field.id;
      if (nonFinite > 0) {
        found.push({
          kind: 'poseNonFinite',
          call,
          field: id,
          count: nonFinite,
          detail: { ...context, first },
        });
      }
      if (far > 0) {
        found.push({ kind: 'poseFar', call, field: id, count: far, detail: { ...context, first } });
      }
      if (frozen > 0) {
        found.push({
          kind: 'frozenInFlight',
          call,
          field: id,
          count: frozen,
          detail: { ...context, first: firstFrozen },
        });
      }
      if (aloft > 0) {
        found.push({
          kind: 'asleepAloft',
          call,
          field: id,
          count: aloft,
          detail: { ...context, first: firstAloft },
        });
      }
      const gone = retired.get(id) ?? 0;
      if (gone >= DROP_MIN) {
        found.push({ kind: 'retiredBurst', call, field: id, count: gone, detail: context });
      }
      const pile = field.pile;
      if (pile) {
        const before = track.piled;
        const now = pile.size;
        if (before - now >= DROP_MIN && before - now >= DROP_SHARE * before) {
          found.push({
            kind: 'pileDrop',
            call,
            field: id,
            count: before - now,
            detail: {
              ...context,
              before,
              now,
              left,
              into,
              from: left > 0 ? { low, high } : undefined,
              airborne: pile.airborne,
              queued: pile.queued,
              live: field.live.size,
              retired: gone,
              flow: this.history.slice(-6),
            },
          });
        }
        track.piled = now;
      }
    }
    for (const id of this.tracks.keys()) if (!world.fields.has(id)) this.tracks.delete(id);
    return found;
  }

  private checkFlow(
    input: PropInput,
    call: number,
    context: { dt: number; grid: ReturnType<typeof gridOf> },
    found: PropAnomaly[],
  ): void {
    const flow = input.flow;
    if (!flow) {
      if (this.hadFlow) found.push({ kind: 'flowLost', call, count: 1, detail: context });
      this.hadFlow = false;
      return;
    }
    if (!this.hadFlow && call > 1) {
      found.push({ kind: 'flowBack', call, count: 1, detail: context });
    }
    this.hadFlow = true;
    const size = `${flow.nx}x${flow.ny}x${flow.nz}`;
    if (this.flowSize && size !== this.flowSize) {
      found.push({
        kind: 'flowResized',
        call,
        count: 1,
        detail: { ...context, from: this.flowSize },
      });
    }
    this.flowSize = size;
    const views = flowViews(flow.buffer, flow);
    let nonFinite = 0;
    let firstBad: string | undefined;
    let peak = 0;
    let peakAt: { face: string; cell: number[] } | undefined;
    let thinnest = Infinity;
    let thinnestAt = 0;
    let squares = 0;
    let fast = 0;
    for (const name of ['u', 'v', 'w', 'density'] as const) {
      const values = views[name];
      for (let i = 0; i < values.length; i++) {
        const value = values[i];
        if (!Number.isFinite(value) || (name === 'density' && !(value > 0))) {
          nonFinite++;
          firstBad ??= `${name}[${i}]=${value}`;
        } else if (name === 'density') {
          if (value < thinnest) {
            thinnest = value;
            thinnestAt = i;
          }
        } else {
          squares += value * value;
          if (Math.abs(value) > FAST) fast++;
          if (Math.abs(value) > peak) {
            peak = Math.abs(value);
            peakAt = { face: name, cell: faceCell(flow, name, i) };
          }
        }
      }
    }
    const faces = views.u.length + views.v.length + views.w.length;
    this.history.push({
      call,
      dt: input.dt,
      peak,
      at: peakAt?.cell,
      rms: Math.sqrt(squares / faces),
      fast,
    });
    if (this.history.length > HISTORY) this.history.shift();
    if (nonFinite > 0) {
      found.push({
        kind: 'flowNonFinite',
        call,
        count: nonFinite,
        detail: { ...context, first: firstBad },
      });
    }
    if (peak > Physics.const.SPEED_OF_SOUND) {
      found.push({
        kind: 'flowSupersonic',
        call,
        count: 1,
        detail: {
          ...context,
          peak,
          at: peakAt,
          wind: flow.wind,
          thinnest: { density: thinnest, cell: cellOf(flow, thinnestAt) },
          // The densities of the cells either side of the fastest face
          about: peakAt && aboutFace(flow, views.density, peakAt),
          history: [...this.history],
        },
      });
    }
    const thin = thinnest < THIN * flow.ambientDensity;
    if (thin && !this.thin) {
      found.push({
        kind: 'flowThin',
        call,
        count: 1,
        detail: { ...context, density: thinnest, cell: cellOf(flow, thinnestAt), peak, at: peakAt },
      });
    }
    this.thin = thin;
  }
}

// The cell (i, j, k) of a face of the staggered grid, counted along its own axis from the low side
function faceCell(flow: AirFlowGrid, name: 'u' | 'v' | 'w', index: number): number[] {
  const sx = flow.nx + (name === 'u' ? 1 : 0);
  const sy = flow.ny + (name === 'v' ? 1 : 0);
  return [index % sx, Math.floor(index / sx) % sy, Math.floor(index / (sx * sy))];
}

function cellOf(flow: AirFlowGrid, index: number): number[] {
  return [
    index % flow.nx,
    Math.floor(index / flow.nx) % flow.ny,
    Math.floor(index / (flow.nx * flow.ny)),
  ];
}

// A face's own cell (low side) and the one past it along its axis
function aboutFace(
  flow: AirFlowGrid,
  density: Float32Array,
  { face, cell }: { face: string; cell: number[] },
): number[] {
  const axis = face === 'u' ? 0 : face === 'v' ? 1 : 2;
  const size = [flow.nx, flow.ny, flow.nz];
  const at = (c: number[]) =>
    c.every((v, k) => v >= 0 && v < size[k])
      ? density[c[0] + flow.nx * (c[1] + flow.ny * c[2])]
      : NaN;
  const below = [...cell];
  below[axis] -= 1;
  return [at(below), at(cell)];
}

// The air grid's box, world units
function gridOf({ flow }: PropInput) {
  if (!flow) return undefined;
  const side = flow.cellSize * flow.unit;
  return {
    low: flow.origin,
    high: [
      flow.origin[0] + flow.nx * side,
      flow.origin[1] + flow.ny * side,
      flow.origin[2] + flow.nz * side,
    ],
    cells: [flow.nx, flow.ny, flow.nz],
  };
}

// Wall-clock milliseconds between two summaries of the anomalies repeating
const SUMMARY_MS = 2000;

/**
 * The main thread's report of the prop simulation's anomalies: the first of each kind in full,
 * then how many more came, at most once every SUMMARY_MS. `recent` keeps the last ones for a
 * look from the console (`world.getSystem('PropWorldSystem').anomalies.recent`).
 */
export class PropAnomalyLog {
  readonly recent: PropAnomaly[] = [];
  private readonly seen = new Set<PropAnomaly['kind']>();
  private readonly since = new Map<PropAnomaly['kind'], number>();
  private last = 0;

  take(found: readonly PropAnomaly[] | undefined): void {
    if (found) {
      for (const anomaly of found) {
        this.recent.push(anomaly);
        if (this.recent.length > 64) this.recent.shift();
        if (!this.seen.has(anomaly.kind)) {
          this.seen.add(anomaly.kind);
          // As text, so a copy of the console holds its detail
          console.warn(`[props] ${anomaly.kind} ${JSON.stringify(anomaly)}`);
        } else {
          this.since.set(anomaly.kind, (this.since.get(anomaly.kind) ?? 0) + 1);
        }
      }
    }
    const now = performance.now();
    if (this.since.size === 0 || now - this.last < SUMMARY_MS) return;
    this.last = now;
    const latest = new Map(this.recent.map((anomaly) => [anomaly.kind, anomaly]));
    console.warn(
      '[props] anomalies since last report',
      Object.fromEntries(
        [...this.since].map(([kind, n]) => [kind, { n, latest: latest.get(kind) }]),
      ),
    );
    this.since.clear();
  }
}
