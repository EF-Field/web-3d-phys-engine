import { SystemPriorities } from '@ecs/constants/systemPriorities';
import type { World } from '@ecs/core/ecs/World';
import { type RenderCapture, WebGPURenderSystem } from '@ecs/systems/rendering/WebGPURenderSystem';
import type { CaptureQuality, CapturedFrame } from '@renderer/frame/capture';
import { afterPresentedFrames } from '@renderer/frame/presented';
import { taaSettleFrames } from '@renderer/webGPU/renderer/passes/TAAPass';
import { PerformanceSystem } from '@ecs/systems/core/PerformanceSystem';
import type { FrameSink } from './sinks';

// Frames a change of the capture may still miss: one in flight, and the one encoded before it
const IN_FLIGHT_FRAMES = 2;

export function renderSystemOf(world: World): WebGPURenderSystem {
  const system = world.getSystem<WebGPURenderSystem>('WebGPURenderSystem', SystemPriorities.RENDER);
  if (!system) throw new Error('[capture] the world has no WebGPURenderSystem');
  return system;
}

function sameCapture(a: RenderCapture | null, b: RenderCapture | null): boolean {
  // Plain data: a background kind, a key colour, a flag and a quality level. Absent quality is
  // the full chain, so an explicit `full` is the same capture.
  const plain = (capture: RenderCapture | null) =>
    capture && {
      background: capture.background,
      keepBackdrop: capture.keepBackdrop,
      quality: capture.quality ?? 'full',
    };
  return JSON.stringify(plain(a)) === JSON.stringify(plain(b));
}

/** The AA history only has to converge for a full-quality capture. */
function settleFrames(quality: CaptureQuality): number {
  return quality === 'full' ? IN_FLIGHT_FRAMES + taaSettleFrames() : 0;
}

/**
 * Sets what the frames are drawn against, and resolves once the picture shows it: the frames
 * in flight are past and the temporal antialiasing has let go of the old background.
 */
export async function applyCapture(
  world: World,
  capture: RenderCapture | null,
  advance: (frames: number) => Promise<void> = afterPresentedFrames,
): Promise<boolean> {
  const system = renderSystemOf(world);
  if (sameCapture(system.getCapture(), capture)) return false;
  system.setCapture(capture);
  const frames = settleFrames(capture?.quality ?? 'full');
  if (frames > 0) await advance(frames);
  return true;
}

/**
 * The picture of the next frame drawn under `capture`; the capture stays set afterwards.
 * `advance` lets a stepped caller supply the frames (no live loop); without it the live loop's
 * next presented frame is awaited. A stepped full-quality capture waits out temporal convergence
 * here because its `apply` already stopped after the request rather than settling the scene.
 */
export async function captureStill(
  world: World,
  capture: RenderCapture,
  advance?: (frames: number) => Promise<void>,
): Promise<CapturedFrame> {
  const step = advance ?? afterPresentedFrames;
  const changed = await applyCapture(world, capture, step);
  const quality = capture.quality ?? 'full';
  if (advance && !changed && quality === 'full') await advance(taaSettleFrames());
  const system = renderSystemOf(world);
  const picture = system.captureFrame();
  if (advance) await advance(1);
  return picture;
}

export interface LiveRecordingStats {
  frames: number;
  /** Seconds of video recorded */
  seconds: number;
  bytes: number;
  queued: number;
  /** Frames the page presented that the recording had no time to take */
  dropped: number;
  /** Seconds of video per second of wall clock: below 1, the world ran slower to keep every frame */
  speed: number;
}

/** A recording of the frames as they are shown, ended by `stop` (finishing the file) or `cancel`. */
export interface ScreenRecording {
  readonly stats: LiveRecordingStats;
  stop(): Promise<void>;
  cancel(): Promise<void>;
}

/**
 * Records the frames as they are presented, at `frameRate`: each frame slot of the wall clock
 * takes the first frame presented in it. A slot passes empty while the previous frame is still
 * being read back or encoded (counted as dropped), so the video never runs ahead of real time;
 * what it costs is that a slow machine records a choppy video, the reason to prefer a replay.
 */
export class LiveRecording implements ScreenRecording {
  readonly stats: LiveRecordingStats = {
    frames: 0,
    seconds: 0,
    bytes: 0,
    queued: 0,
    dropped: 0,
    speed: 1,
  };
  private running = true;
  private busy = false;
  private readonly startedAt = performance.now();
  private nextSlot = 0;
  private frame = 0;
  private readonly done: Promise<void>;
  private finishDone!: () => void;

  constructor(
    private readonly world: World,
    private readonly sink: FrameSink,
    private readonly frameRate: number,
    private readonly onProgress: (stats: LiveRecordingStats) => void,
  ) {
    this.done = new Promise((resolve) => (this.finishDone = resolve));
    this.frame = requestAnimationFrame(this.tick);
  }

  private readonly tick = (): void => {
    if (!this.running) return;
    this.frame = requestAnimationFrame(this.tick);
    const slot = Math.floor(((performance.now() - this.startedAt) / 1000) * this.frameRate);
    if (slot < this.nextSlot) return;
    if (this.busy) {
      this.stats.dropped += slot - this.nextSlot + 1;
      this.nextSlot = slot + 1;
      return;
    }
    this.nextSlot = slot + 1;
    this.busy = true;
    void this.take(slot).finally(() => {
      this.busy = false;
      if (!this.running) this.finishDone();
    });
  };

  private async take(slot: number): Promise<void> {
    const frame = await renderSystemOf(this.world).captureFrame();
    // At its slot's time: a slot that passed empty shows the frame before it for longer
    await this.sink.add(frame, slot / this.frameRate);
    Object.assign(this.stats, this.sink.stats);
    this.stats.seconds = (slot + 1) / this.frameRate;
    this.onProgress({ ...this.stats });
  }

  /** Stops taking frames, waits for the last one and finishes the file. */
  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    cancelAnimationFrame(this.frame);
    if (this.busy) await this.done;
    await this.sink.finish();
    Object.assign(this.stats, this.sink.stats);
    this.onProgress({ ...this.stats });
  }

  async cancel(): Promise<void> {
    this.running = false;
    cancelAnimationFrame(this.frame);
    if (this.busy) await this.done;
    await this.sink.cancel();
  }
}

// The logic step the application's loop takes (GameLoop: PerformanceSystem's time step)
function logicStep(world: World): number {
  return (
    world
      .getSystem<PerformanceSystem>('PerformanceSystem', SystemPriorities.PERFORMANCE)
      ?.getCurrentTimeStep() ?? DEFAULT_LOGIC_STEP
  );
}

const DEFAULT_LOGIC_STEP = 1 / 60;
// A logic step this close to the accumulated time is due: the sums are of float steps
const STEP_EPSILON = 1e-9;

/**
 * Records every frame: the recording steps the world itself (ReplaySession.takeOver), each
 * frame by exactly 1 / frameRate seconds, and takes the next step only once the frame is read
 * back and the encoder has room. Nothing is dropped; when the reading back and encoding take
 * longer than a frame, the world runs slower than real time while recording (stats.speed), and
 * the video still plays at the right speed. The player's input is taken live between frames.
 */
export class SteppedRecording implements ScreenRecording {
  readonly stats: LiveRecordingStats = {
    frames: 0,
    seconds: 0,
    bytes: 0,
    queued: 0,
    dropped: 0,
    speed: 1,
  };
  private running = true;
  private readonly done: Promise<void>;

  constructor(
    private readonly world: World,
    private readonly sink: FrameSink,
    private readonly frameRate: number,
    private readonly onProgress: (stats: LiveRecordingStats) => void,
  ) {
    this.done = this.run();
  }

  private async run(): Promise<void> {
    const world = this.world;
    const render = renderSystemOf(world);
    const frameTime = 1 / this.frameRate;
    const release = world.replay.takeOver();
    const startedAt = performance.now();
    let pending = 0;
    try {
      // The frame in flight when the steps were taken over is the loop's
      await render.idle();
      while (this.running) {
        pending += frameTime;
        const step = logicStep(world);
        while (pending >= step - STEP_EPSILON) {
          await world.replay.step(() => world.updateLogic(step));
          pending -= step;
        }
        const picture = render.captureFrame();
        await world.replay.step(() => world.updateRender(frameTime));
        await this.sink.add(await picture, this.stats.frames / this.frameRate);
        await render.idle();
        Object.assign(this.stats, this.sink.stats);
        this.stats.seconds = this.stats.frames / this.frameRate;
        this.stats.speed = this.stats.seconds / ((performance.now() - startedAt) / 1000);
        this.onProgress({ ...this.stats });
        // The page's own work between frames: input events, the panel, the browser's paint
        await nextAnimationFrame();
      }
    } finally {
      release();
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.done;
    await this.sink.finish();
    Object.assign(this.stats, this.sink.stats);
    this.onProgress({ ...this.stats });
  }

  async cancel(): Promise<void> {
    this.running = false;
    await this.done.catch(() => undefined);
    await this.sink.cancel();
  }
}

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}
