import type { PropModule, PropStep } from './PropModule';
import type { PropRows } from './PropRows';

// Seconds a prop takes to shrink away
const SHRINK = 0.4;
// The share of the field's life the first is gone after: they go one by one, not all at once
const FIRST_GONE = 0.6;

/** The end of props that are there for a while: over the end of it they shrink away one by one. */
export class Fading implements PropModule {
  private age = 0;
  // The age each prop is gone at; the props by it, and the first of them still there
  private readonly ends: Float32Array;
  private readonly order: Uint32Array;
  private first = 0;

  /** `lifetime`: seconds until the last is gone. */
  constructor(
    private readonly rows: PropRows,
    lifetime: number,
  ) {
    const { count, random } = rows;
    this.order = new Uint32Array(count);
    // Shuffled as it is filled
    for (let n = 0; n < count; n++) {
      const at = Math.floor(random() * (n + 1));
      this.order[n] = this.order[at];
      this.order[at] = n;
    }
    this.ends = new Float32Array(count);
    for (let n = 0; n < count; n++) {
      this.ends[this.order[n]] = lifetime * (FIRST_GONE + ((1 - FIRST_GONE) * (n + 0.5)) / count);
    }
  }

  gather({ field, dt, posed }: PropStep): void {
    const { rows, ends, order } = this;
    this.age += dt;
    for (let n = this.first; n < order.length; n++) {
      const index = order[n];
      const left = (ends[index] - this.age) / SHRINK;
      if (left >= 1) break;
      if (left > 0) {
        field.shrink(index, left);
        rows.holderOf(index)?.resized?.(index);
        posed(index);
        continue;
      }
      rows.give(index, 0);
      field.clear(index);
      this.first = n + 1;
    }
  }
}
