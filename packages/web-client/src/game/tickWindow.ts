/** Milliseconds a tick took over a window of ticks: the mean and the longest. */
export interface TickTime {
  mean: number;
  peak: number;
}

/** Collects tick durations until taken; taking starts a new window. */
export class TickWindow {
  private sum = 0;
  private count = 0;
  private peak = 0;
  private last: TickTime = { mean: 0, peak: 0 };

  add(ms: number): void {
    this.sum += ms;
    this.count++;
    if (ms > this.peak) this.peak = ms;
  }

  /** The window since the last take; a window with no tick repeats the last one. */
  take(): TickTime {
    if (this.count > 0) {
      this.last = { mean: this.sum / this.count, peak: this.peak };
      this.sum = 0;
      this.count = 0;
      this.peak = 0;
    }
    return this.last;
  }
}
