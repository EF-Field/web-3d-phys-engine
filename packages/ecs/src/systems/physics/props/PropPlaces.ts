import { KeptGrid } from '../../../core/spatial/KeptGrid';
import { type Scope, Selection } from '../../../core/spatial/Scope';
import { POSE_FLOATS } from './protocol';

// Metres: how wide the columns are that a field's props are found by on the main thread
const COLUMN = 0.5;

/**
 * Where a field's props are, as the simulation's last result left them, for the main thread to
 * find those a place holds. A result says which props moved (`moved`), and they are taken in when
 * something is next looked for: a field nothing looks into costs only their list.
 */
export class PropPlaces {
  private readonly grid: KeptGrid;
  private readonly found = new Selection();
  // Props moved since the grid last took them in, and a flag per prop of whether it is listed
  private readonly stale: number[] = [];
  private readonly listed: Uint8Array;

  /** `poses`: the props' poses (POSE_FLOATS a prop), world units, `unit` to the metre. */
  constructor(
    private readonly poses: Float32Array,
    unit: number,
  ) {
    this.grid = new KeptGrid(COLUMN * unit, { planar: true });
    this.listed = new Uint8Array(poses.length / POSE_FLOATS);
  }

  /** A prop's pose is another. */
  moved(index: number): void {
    if (this.listed[index]) return;
    this.listed[index] = 1;
    this.stale.push(index);
  }

  /**
   * The props in the world in the columns `scope` reaches into, each once: all that lie in it,
   * and some beside it. It holds until the next call.
   */
  select(scope: Scope): Selection {
    const { grid, poses } = this;
    for (const index of this.stale) {
      this.listed[index] = 0;
      const at = index * POSE_FLOATS;
      // One out of the world is drawn at no size
      if (poses[at + 7] > 0) grid.put(index, poses[at], poses[at + 1], poses[at + 2]);
      else grid.remove(index);
    }
    this.stale.length = 0;
    grid.trim();
    grid.selectThings(scope, this.found);
    return this.found;
  }
}
