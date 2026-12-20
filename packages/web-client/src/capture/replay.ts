import type { World } from '@ecs/core/ecs/World';
import type { ReplayDivergence, ReplayLog } from '@ecs/core/replay/ReplaySession';
import type { FrameSink } from './sinks';
import { renderSystemOf } from './session';

// A frame time within this of a step's time is the step's: the times are sums of float deltas
const TIME_EPSILON = 1e-9;

export interface ReplayRenderProgress {
  /** Seconds of the recorded run played so far, and in all */
  time: number;
  duration: number;
  /** Frames written to the sink */
  frames: number;
  bytes: number;
}

/** Seconds the recorded run lasts: its render steps' deltas, summed. */
export function replayDuration(log: ReplayLog): number {
  let time = 0;
  for (const entry of log.entries) if (entry.k === 'render') time += entry.dt;
  return time;
}

/**
 * Plays `log` on the world as fast as the frames can be drawn and read back, each step with its
 * recorded delta, and writes the picture to `sink` at `frameRate`: output frame k (at k /
 * frameRate seconds) is the picture of the first render step at or after that time, so a rate
 * above the recording's repeats frames and one below skips them. The world must be at the
 * log's start (the application's) and its loop's steps are refused meanwhile
 * (ReplaySession.admits). Resolves with where the run first left its recording, if it did.
 */
export async function renderReplay(
  world: World,
  log: ReplayLog,
  sink: FrameSink,
  frameRate: number,
  onProgress: (progress: ReplayRenderProgress) => void,
  cancelled: () => boolean,
): Promise<ReplayDivergence | undefined> {
  const replay = world.replay;
  const render = renderSystemOf(world);
  const duration = replayDuration(log);
  let time = 0;
  let written = 0;
  // As the recording started: every channel's last result in, none taken
  await replay.settleChannels();
  replay.play(log);
  try {
    for (let entry = replay.next(); entry; entry = replay.next()) {
      if (cancelled()) break;
      if (entry.k === 'input' || entry.k === 'command') {
        replay.deliver(entry);
        continue;
      }
      if (entry.k === 'logic') {
        await replay.drive(entry, () => world.updateLogic(entry.dt));
        continue;
      }
      time += entry.dt;
      let shows = 0;
      while ((written + shows) / frameRate <= time + TIME_EPSILON) shows++;
      // The frame before must be done, or this step's frame would be skipped
      // (WebGPURenderSystem draws one at a time)
      await render.idle();
      const picture = shows > 0 ? render.captureFrame() : undefined;
      await replay.drive(entry, () => world.updateRender(entry.dt));
      if (!picture) continue;
      const frame = await picture;
      for (let n = 0; n < shows; n++) await sink.add(frame, written++ / frameRate);
      onProgress({ time, duration, frames: written, bytes: sink.stats.bytes });
    }
  } finally {
    replay.stopPlaying();
  }
  return replay.divergence;
}
