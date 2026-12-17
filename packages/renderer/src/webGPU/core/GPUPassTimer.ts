import { gpuTimingSettings, publishGPUTimings } from '../../frame/gpuTimings';
import { ServiceTokens } from './decorators/DIContainer';
import { Inject, Injectable } from './decorators/inject';
import { passTimes } from './passTimes';
import { WebGPUContext } from './WebGPUContext';

// Two timestamps per pass; a frame's chain has well under this many passes (bloom's mip
// chain is the longest run of them)
const MAX_PASSES_PER_FRAME = 64;
const QUERY_COUNT = MAX_PASSES_PER_FRAME * 2;
const QUERY_BYTES = QUERY_COUNT * 8;

// Frames averaged into one published report
const REPORT_WINDOW = 60;

/** One frame's timestamp storage. Pooled: a frame holds it from encode until its readback maps. */
interface FrameQueries {
  querySet: GPUQuerySet;
  resolve: GPUBuffer;
  readback: GPUBuffer;
  labels: string[];
  // Steps each pass runs, in the labels' order
  steps: number[];
}

/**
 * GPU time per pass, measured with timestamp queries (WebGPU `timestamp-query`).
 *
 * A frame is identified by its command encoder: `beginFrame(encoder)` gives it its own query
 * set, every pass asks `timestampWrites(encoder, label)` for the writes of its descriptor, and
 * `endFrame` / `collect` resolve and read them back. Keying on the encoder rather than holding
 * a "current frame" lets two render() calls overlap (a frame awaiting a pipeline compile while
 * the next one encodes) without their queries interleaving.
 *
 * A pass's time is what it adds to the frame (passTimes), passes sharing a label summed (the
 * bloom chain is one row). Reports are means over
 * REPORT_WINDOW frames, published to frame/gpuTimings. Chrome quantizes timestamps to 100 µs
 * unless WebGPU developer features are on; the error is per timestamp and averages out over
 * the window, but a single frame's value is only good to that grid.
 */
@Injectable(ServiceTokens.GPU_PASS_TIMER)
export class GPUPassTimer {
  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.WEBGPU_CONTEXT) private accessor context!: WebGPUContext;

  private readonly free: FrameQueries[] = [];
  private readonly frames = new Map<GPUCommandEncoder, FrameQueries>();

  private readonly sums = new Map<string, number>();
  private readonly stepSums = new Map<string, number>();
  private spanSum = 0;
  private overlapSum = 0;
  // When the last pass of the frame before ended
  private previousEnd?: bigint;
  private windowFrames = 0;

  get supported(): boolean {
    return this.context.hasFeature('timestamp-query');
  }

  /**
   * Start timing the frame this encoder records, when timing is switched on
   * (gpuTimingSettings) and the device has the feature.
   */
  beginFrame(encoder: GPUCommandEncoder): void {
    if (!gpuTimingSettings.enabled || !this.supported) {
      this.resetWindow();
      return;
    }
    const frame = this.free.pop() ?? this.createFrameQueries();
    frame.labels.length = 0;
    frame.steps.length = 0;
    this.frames.set(encoder, frame);
  }

  /**
   * The writes for a pass of a timed frame; undefined (no timing) for an untimed encoder.
   * `steps` is how many steps of a simulation the pass runs, reported beside its time.
   */
  timestampWrites(
    encoder: GPUCommandEncoder,
    label: string,
    steps = 1,
  ): GPURenderPassTimestampWrites | undefined {
    const frame = this.frames.get(encoder);
    if (!frame || frame.labels.length >= MAX_PASSES_PER_FRAME) return undefined;
    const index = frame.labels.length;
    frame.labels.push(label);
    frame.steps.push(steps);
    return {
      querySet: frame.querySet,
      beginningOfPassWriteIndex: index * 2,
      endOfPassWriteIndex: index * 2 + 1,
    };
  }

  /** Record the resolve and the copy to the readback buffer. Before `encoder.finish()`. */
  endFrame(encoder: GPUCommandEncoder): void {
    const frame = this.frames.get(encoder);
    if (!frame) return;
    const count = frame.labels.length * 2;
    if (count > 0) {
      encoder.resolveQuerySet(frame.querySet, 0, count, frame.resolve, 0);
      encoder.copyBufferToBuffer(frame.resolve, 0, frame.readback, 0, count * 8);
    }
  }

  /** Read the frame's timestamps back. After the encoder's command buffer is submitted. */
  collect(encoder: GPUCommandEncoder): void {
    const frame = this.frames.get(encoder);
    if (!frame) return;
    this.frames.delete(encoder);
    if (frame.labels.length === 0) {
      this.free.push(frame);
      return;
    }
    frame.readback.mapAsync(GPUMapMode.READ).then(
      () => {
        const times = new BigInt64Array(
          frame.readback.getMappedRange(),
          0,
          frame.labels.length * 2,
        );
        this.accumulate(frame, times);
        frame.readback.unmap();
        this.free.push(frame);
      },
      // Device loss: the frame's storage goes with the device
      () => undefined,
    );
  }

  private accumulate({ labels, steps }: FrameQueries, times: BigInt64Array): void {
    let first = times[0];
    let last = times[1];
    for (let i = 0; i < labels.length; i++) {
      const begin = times[i * 2];
      const end = times[i * 2 + 1];
      if (begin < first) first = begin;
      if (end > last) last = end;
      this.stepSums.set(labels[i], (this.stepSums.get(labels[i]) ?? 0) + steps[i]);
    }
    for (const [label, ms] of passTimes(labels, times)) {
      this.sums.set(label, (this.sums.get(label) ?? 0) + ms);
    }
    this.spanSum += Number(last - first) / 1e6;
    if (this.previousEnd !== undefined && this.previousEnd > first) {
      this.overlapSum += Number(this.previousEnd - first) / 1e6;
    }
    this.previousEnd = last;
    this.windowFrames++;

    if (this.windowFrames >= REPORT_WINDOW) {
      const passes: Record<string, number> = {};
      let total = 0;
      for (const [label, sum] of this.sums) {
        passes[label] = sum / this.windowFrames;
        total += passes[label];
      }
      publishGPUTimings({
        frames: this.windowFrames,
        passes,
        steps: Object.fromEntries(
          [...this.stepSums].map(([label, sum]) => [label, sum / this.windowFrames]),
        ),
        total,
        span: this.spanSum / this.windowFrames,
        overlap: this.overlapSum / this.windowFrames,
      });
      this.resetWindow();
    }
  }

  private resetWindow(): void {
    this.sums.clear();
    this.stepSums.clear();
    this.spanSum = 0;
    this.overlapSum = 0;
    this.windowFrames = 0;
  }

  private createFrameQueries(): FrameQueries {
    return {
      querySet: this.device.createQuerySet({
        label: 'gpu_pass_timer',
        type: 'timestamp',
        count: QUERY_COUNT,
      }),
      resolve: this.device.createBuffer({
        label: 'gpu_pass_timer_resolve',
        size: QUERY_BYTES,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      }),
      readback: this.device.createBuffer({
        label: 'gpu_pass_timer_readback',
        size: QUERY_BYTES,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      }),
      labels: [],
      steps: [],
    };
  }
}
