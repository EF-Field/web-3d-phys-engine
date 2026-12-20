// The export panel's state and actions: stills, live recordings, and recorded runs played back
// into a video. Framework-free like the workbench store; the panel subscribes per slice, and
// the per-frame counters are written at most a few times a second.

import type { World } from '@ecs/core/ecs/World';
import type { ReplayDivergence } from '@ecs/core/replay/ReplaySession';
import type { RenderCapture } from '@ecs/systems/rendering/WebGPURenderSystem';
import type { ImageWorkers } from '@renderer/capture/pool';
import type { CaptureBackground } from '@renderer/frame/capture';
import { createJSONStorage, persist } from 'zustand/middleware';
import { createStore } from 'zustand/vanilla';
import {
  listReplays,
  readReplay,
  removeReplay,
  saveReplay,
  setPendingCapture,
  type StoredReplay,
} from '../../capture/logs';
import { type KeyColorId, keyColorOf, recommendKeyColor } from '../../capture/keyColors';
import { type MemoryReading, readMemory } from '../../capture/memory';
import { type ReplayRenderProgress, renderReplay } from '../../capture/replay';
import {
  applyCapture,
  captureStill,
  LiveRecording,
  type LiveRecordingStats,
  type ScreenRecording,
  SteppedRecording,
} from '../../capture/session';
import { download, type ExportFormat, exportFormatInfo } from '../../capture/formats';
import type { FrameSink } from '../../capture/sinks';
import {
  bootHGRPCapture,
  currentHGRPSceneRequest,
  type HGRPCaptureBoot,
  hgrpRequestLabel,
  reloadForCapture,
} from '../../stages/hgrp/recording';
import { enterHGRPControl, hgrpControlled } from '../../stages/hgrp/control';
import { subjectHGRPCharacter } from './store';

export type CaptureBackgroundKind = CaptureBackground['kind'];

export type CapturePhase =
  // Nothing running
  | 'idle'
  // The page was loaded for a capture and is setting its start up
  | 'starting'
  // The frames are recorded as they are shown
  | 'live'
  // The player's operations are recorded
  | 'recording'
  // A recorded run's start is set up; rendering it waits for the user
  | 'replayReady'
  // A recorded run is being played into a video
  | 'rendering';

export interface CaptureState {
  background: CaptureBackgroundKind;
  keyColor: KeyColorId;
  // The floor and the set stay behind a transparent or keyed subject
  keepBackdrop: boolean;
  // Shares of the subject each key colour would take with it, from the last recommendation
  keyShares: Record<KeyColorId, number> | undefined;
  format: ExportFormat;
  formats: readonly ExportFormat[];
  frameRate: number;
  // Screen recordings keep every frame, the world slowing down while it records if it must
  everyFrame: boolean;
  phase: CapturePhase;
  live: LiveRecordingStats | undefined;
  memory: MemoryReading | undefined;
  replays: readonly StoredReplay[];
  // The run set up to be rendered
  replay: StoredReplay | undefined;
  render: ReplayRenderProgress | undefined;
  // How the last rendered run went: undefined while none has finished
  divergence: ReplayDivergence | 'none' | undefined;
  // Seconds recorded so far, while operations are recorded
  recorded: number;
  error: string | undefined;
}

export const FRAME_RATES = [24, 30, 60] as const;

// The choices the panel offers outlive the page: a recording is made and rendered on pages
// loaded for it, which must keep what was chosen before
export const capture = createStore<CaptureState>()(
  persist(
    (): CaptureState => ({
      background: 'scene',
      keyColor: 'green',
      keepBackdrop: false,
      keyShares: undefined,
      format: 'mp4-h264',
      formats: [],
      frameRate: 60,
      everyFrame: true,
      phase: 'idle',
      live: undefined,
      memory: undefined,
      replays: [],
      replay: undefined,
      render: undefined,
      divergence: undefined,
      recorded: 0,
      error: undefined,
    }),
    {
      name: 'hgrp-capture-options',
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        background: state.background,
        keyColor: state.keyColor,
        keepBackdrop: state.keepBackdrop,
        format: state.format,
        frameRate: state.frameRate,
        everyFrame: state.everyFrame,
      }),
    },
  ),
);

// What runs while the page captures: the world, the live recording or render in progress, and
// the memory reading's timer. Held in one record the actions share, not in module bindings
// spread over the file.
interface Running {
  world: World | undefined;
  images: ImageWorkers | undefined;
  live: ScreenRecording | undefined;
  cancelRender: boolean;
  memoryTimer: number | undefined;
  label: string;
}
const running: Running = {
  world: undefined,
  images: undefined,
  live: undefined,
  cancelRender: false,
  memoryTimer: undefined,
  label: '',
};

// How often the memory reading is refreshed while a recording or a render runs
const MEMORY_INTERVAL_MS = 2000;
// How often the recorded seconds are refreshed while operations are recorded
const RECORDED_INTERVAL_MS = 500;

function patch(next: Partial<CaptureState>): void {
  capture.setState(next);
}

function world(): World {
  if (!running.world) throw new Error('[capture] the export panel has no world');
  return running.world;
}

function sinks(): Promise<typeof import('../../capture/sinks')> {
  return import('../../capture/sinks');
}

function images(): ImageWorkers {
  if (!running.images) throw new Error('[capture] the export panel has no workers');
  return running.images;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/** The capture the panel's choices make. */
export function chosenCapture(state: CaptureState = capture.getState()): RenderCapture {
  const background: CaptureBackground =
    state.background === 'key'
      ? { kind: 'key', color: keyColorOf(state.keyColor).color }
      : { kind: state.background };
  return { background, keepBackdrop: state.keepBackdrop };
}

function baseName(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `hgrp-${stamp}`;
}

/**
 * Connects the panel to the world, and on a page loaded for a capture, starts it once the
 * scene is ready (`ready`: the page's own request applied).
 */
export function installCapture(world: World, ready: Promise<void>, images: ImageWorkers): void {
  running.world = world;
  running.images = images;
  void refreshReplays();
  // The background chosen on an earlier page shows once the renderer runs
  void ready.then(showChosenBackground);
  void bootHGRPCapture(world, ready, begin, () => patch({ phase: 'starting' })).catch(
    (error: unknown) => {
      patch({ phase: 'idle', error: message(error) });
    },
  );
}

function begin(boot: HGRPCaptureBoot): void {
  const replay = world().replay;
  if (boot.kind === 'record') {
    replay.record(boot.start, boot.seed);
    running.label = boot.label;
    patch({ phase: 'recording', recorded: 0, error: undefined });
    watchRecorded();
    return;
  }
  void listReplays().then((replays) => {
    patch({
      phase: 'replayReady',
      replays,
      replay: replays.find((entry) => entry.id === boot.id),
      divergence: undefined,
      error: undefined,
    });
  });
}

async function refreshReplays(): Promise<void> {
  patch({ replays: await listReplays() });
}

/** The formats this browser can write the canvas at the chosen rate with. */
export async function refreshFormats(): Promise<void> {
  const width = Math.round(window.innerWidth * window.devicePixelRatio);
  const height = Math.round(window.innerHeight * window.devicePixelRatio);
  // The encoders load with the panel's first look at them, not with the page
  const { availableFormats } = await sinks();
  const formats = await availableFormats(width, height, capture.getState().frameRate);
  const { format } = capture.getState();
  patch({ formats, format: formats.includes(format) ? format : formats[0] });
}

/** Sets a choice of the panel; the background shows in the viewport at once. */
export function setCaptureOption(next: Partial<CaptureState>): void {
  patch(next);
  if ('frameRate' in next) void refreshFormats();
  const { background, keepBackdrop, keyColor } = next;
  if (background !== undefined || keepBackdrop !== undefined || keyColor !== undefined) {
    void showChosenBackground();
  }
}

// The viewport shows the background the exports are drawn against, so what is seen is what
// is exported; the scene itself needs no capture set
async function showChosenBackground(): Promise<void> {
  const state = capture.getState();
  const plain = state.background === 'scene';
  await applyCapture(world(), plain ? null : chosenCapture(state));
}

/**
 * Of the key colours, the one a keyer would take least of the subject with: measured on a
 * transparent picture of the scene as it is now, then chosen.
 */
export async function recommendKey(): Promise<void> {
  try {
    const frame = await captureStill(world(), {
      background: { kind: 'transparent' },
      keepBackdrop: false,
    });
    const { id, shares } = recommendKeyColor(frame);
    patch({ keyColor: id, keyShares: shares, background: 'key' });
  } catch (error) {
    patch({ error: message(error) });
  } finally {
    await showChosenBackground();
  }
}

/** Saves the next frame against the chosen background as a PNG (with alpha when transparent). */
export async function takeScreenshot(): Promise<void> {
  try {
    const chosen = chosenCapture();
    const frame = await captureStill(world(), chosen);
    const png = await images().encodePNG(frame, chosen.background.kind === 'transparent');
    download(
      new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' }),
      `${baseName()}.png`,
    );
    patch({ error: undefined });
  } catch (error) {
    patch({ error: message(error) });
  } finally {
    await showChosenBackground();
  }
}

function watchMemory(): void {
  stopWatchingMemory();
  const read = () => void readMemory().then((memory) => patch({ memory }));
  read();
  running.memoryTimer = window.setInterval(read, MEMORY_INTERVAL_MS);
}

function stopWatchingMemory(): void {
  if (running.memoryTimer !== undefined) window.clearInterval(running.memoryTimer);
  running.memoryTimer = undefined;
}

function watchRecorded(): void {
  const timer = window.setInterval(() => {
    if (capture.getState().phase !== 'recording') {
      window.clearInterval(timer);
      return;
    }
    patch({ recorded: world().replay.recordedTime });
  }, RECORDED_INTERVAL_MS);
}

// Opens the chosen format at the destination the user picks: inside the click (the pickers
// need its gesture)
async function openChosenSink(): Promise<FrameSink> {
  const { format, frameRate } = capture.getState();
  // Loaded already when the panel listed the formats: the picker must open within the click's
  // user activation
  const { chooseDestination, openSink } = await sinks();
  const destination = await chooseDestination(format, baseName());
  return openSink(format, destination, frameRate, images());
}

/** Starts recording the frames as they are shown, into a file the user picks. */
export async function startLiveRecording(): Promise<void> {
  if (capture.getState().phase !== 'idle') return;
  try {
    const sink = await openChosenSink();
    await applyCapture(world(), chosenCapture());
    const { frameRate, everyFrame } = capture.getState();
    const onProgress = (live: LiveRecordingStats) => patch({ live });
    running.live = everyFrame
      ? new SteppedRecording(world(), sink, frameRate, onProgress)
      : new LiveRecording(world(), sink, frameRate, onProgress);
    patch({ phase: 'live', live: undefined, error: undefined });
    watchMemory();
  } catch (error) {
    if (!isAbort(error)) patch({ error: message(error) });
  }
}

export async function stopLiveRecording(): Promise<void> {
  const live = running.live;
  if (!live) return;
  running.live = undefined;
  try {
    await live.stop();
  } catch (error) {
    patch({ error: message(error) });
  } finally {
    stopWatchingMemory();
    patch({ phase: 'idle' });
    await showChosenBackground();
  }
}

/**
 * Records the player's operations from the scene as it is now: the page loads again with it,
 * and the recording starts once it is set up.
 */
export async function startOperationRecording(): Promise<void> {
  // What is recorded is control-mode play: a run starts under control, of the selected
  // character when none is controlled yet
  if (!hgrpControlled()) {
    const subject = subjectHGRPCharacter();
    if (!subject) return;
    try {
      await enterHGRPControl(world(), subject);
    } catch (error) {
      patch({ error: message(error) });
      return;
    }
  }
  const start = currentHGRPSceneRequest();
  const seed = Math.floor(Math.random() * 0x7fffffff);
  await setPendingCapture({ kind: 'record', start, seed, label: hgrpRequestLabel(start) });
  reloadForCapture();
}

/** Ends the operation recording and keeps the run in the page's database. */
export async function stopOperationRecording(): Promise<void> {
  if (capture.getState().phase !== 'recording') return;
  const log = world().replay.stopRecording();
  patch({ phase: 'idle' });
  try {
    await saveReplay(log, running.label);
    await refreshReplays();
  } catch (error) {
    patch({ error: message(error) });
  }
}

/** Loads the page again with the run's start, ready to render it. */
export async function prepareReplay(id: string): Promise<void> {
  await setPendingCapture({ kind: 'replay', id });
  reloadForCapture();
}

/** Gives up the run loaded for rendering: the world goes on live from its start. */
export function discardPreparedReplay(): void {
  if (capture.getState().phase !== 'replayReady') return;
  world().replay.release();
  patch({ phase: 'idle', replay: undefined });
}

export async function deleteReplay(id: string): Promise<void> {
  await removeReplay(id);
  await refreshReplays();
}

/** Renders the run set up into a file the user picks, against the chosen background. */
export async function renderPreparedReplay(): Promise<void> {
  const { replay, phase, frameRate } = capture.getState();
  if (!replay || phase !== 'replayReady') return;
  let sink: FrameSink;
  try {
    sink = await openChosenSink();
  } catch (error) {
    if (!isAbort(error)) patch({ error: message(error) });
    return;
  }
  running.cancelRender = false;
  patch({ phase: 'rendering', render: undefined, divergence: undefined, error: undefined });
  watchMemory();
  try {
    const log = await readReplay(replay.id);
    await applyCapture(world(), chosenCapture());
    const divergence = await renderReplay(
      world(),
      log,
      sink,
      frameRate,
      (render) => patch({ render }),
      () => running.cancelRender,
    );
    if (running.cancelRender) await sink.cancel();
    else await sink.finish();
    patch({ divergence: divergence ?? 'none' });
  } catch (error) {
    await sink.cancel().catch(() => undefined);
    patch({ error: message(error) });
  } finally {
    stopWatchingMemory();
    // The world goes on live from where the run ended
    patch({ phase: 'idle', replay: undefined });
    await showChosenBackground();
  }
}

export function cancelReplayRender(): void {
  running.cancelRender = true;
}

/** Whether a format keeps the picture's alpha. */
export function formatKeepsAlpha(format: ExportFormat): boolean {
  return exportFormatInfo(format).alpha;
}
