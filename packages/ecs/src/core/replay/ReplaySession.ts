import { uniformFloat64 } from 'pure-rand/distribution/uniformFloat64';
import { mersenne } from 'pure-rand/generator/mersenne';
import type { InputAction } from './input';

/**
 * One step of a recorded run, in the order the world took them. A logic or render step is one
 * World.updateLogic / updateRender call with its delta; the channels named in `arrived` are
 * the asynchronous results (a worker's answer) the step took; `digest` is a fingerprint of the
 * world after a render step. An input is an action the player made between two steps; a command
 * is an operation of the application (a squad switch) made there.
 */
export type ReplayEntry =
  | { k: 'logic'; dt: number; arrived?: string[] }
  | { k: 'render'; dt: number; arrived?: string[]; digest?: number }
  | { k: 'input'; action: InputAction }
  | { k: 'command'; name: string; args: unknown[] };

export const REPLAY_LOG_VERSION = 1;

/** A recorded run: where it starts (the application's own description), its seed, its steps. */
export interface ReplayLog {
  version: typeof REPLAY_LOG_VERSION;
  seed: number;
  start: unknown;
  entries: ReplayEntry[];
}

export type ReplayMode = 'live' | 'record' | 'play';

export type StepEntry = Extract<ReplayEntry, { k: 'logic' | 'render' }>;

/** Where a played run first left its recording: the render step and both fingerprints. */
export interface ReplayDivergence {
  renderStep: number;
  recorded: number;
  played: number;
}

/**
 * What makes a run of the world repeatable, owned by the world: its random numbers, and while a
 * run is recorded or played, the steps it takes and what reaches it from outside between them.
 *
 * - `live` (default): nothing is kept; the random source is seeded once and runs on.
 * - `record`: every step the world takes, every input and command, every asynchronous result a
 *   system takes, goes into `log`, so the same run can be taken again.
 * - `play`: the world is driven from a log (by the application's driver, which calls the world's
 *   updates with the logged deltas and delivers the inputs and commands); a system with an
 *   asynchronous channel asks `arrived(channel)` to take its result exactly where it was taken.
 *
 * The same start (the application's), the same steps, inputs, commands, arrivals and seed make
 * the same run; `divergence` reports the first render step whose fingerprint differs.
 */
export class ReplaySession {
  private modeValue: ReplayMode = 'live';
  private held = false;
  private driving = false;
  private takenOver = false;
  private generator = mersenne(0);
  private recording: ReplayLog | undefined;
  private playing: ReplayLog | undefined;
  private current: StepEntry | undefined;
  // Playing: the next entry of the log, and the step the driver is about to take
  private cursor = 0;
  private pending: StepEntry | undefined;
  private renderSteps = 0;
  private recordedSeconds = 0;
  private firstDivergence: ReplayDivergence | undefined;
  private inputTarget: ((action: InputAction) => void) | undefined;
  private readonly commands = new Map<string, (...args: unknown[]) => void>();
  private readonly channels = new Map<string, () => Promise<void>>();

  get mode(): ReplayMode {
    return this.modeValue;
  }

  /** A uniform number in [0, 1) from the world's seeded source. */
  random(): number {
    return uniformFloat64(this.generator);
  }

  /**
   * Holds the world's time at its start until a recording or a playing begins: no logic step
   * runs, and the render steps run with no simulated time passing (World: the simulation systems
   * pose and draw what there is at a step of 0; the presentation clock, the camera's and the
   * drawing's, runs on), so the state a run starts from does not depend on how long the scene
   * took to load. The player's devices are not listened to meanwhile.
   */
  hold(): void {
    this.held = true;
  }

  /** Lets the held time run again without a recording or a playing. */
  release(): void {
    this.held = false;
  }

  get holding(): boolean {
    return this.held;
  }

  /** Starts recording from the next step, seeded with `seed`; `start` is kept with the log. */
  record(start: unknown, seed: number): void {
    this.reset(seed);
    this.modeValue = 'record';
    this.recording = { version: REPLAY_LOG_VERSION, seed, start, entries: [] };
  }

  /** Seconds of the run recorded so far: its render steps' deltas. */
  get recordedTime(): number {
    return this.recordedSeconds;
  }

  /** Ends a recording and hands its log over; the world is live again. */
  stopRecording(): ReplayLog {
    const log = this.recording;
    if (!log || this.modeValue !== 'record') throw new Error('[replay] not recording');
    this.modeValue = 'live';
    this.recording = undefined;
    this.current = undefined;
    return log;
  }

  /** Prepares to be driven from `log`: its seed, and its steps checked as they are taken. */
  play(log: ReplayLog): void {
    if (log.version !== REPLAY_LOG_VERSION) {
      throw new Error(`[replay] log version ${log.version}, expected ${REPLAY_LOG_VERSION}`);
    }
    this.reset(log.seed);
    this.modeValue = 'play';
    this.playing = log;
  }

  stopPlaying(): void {
    this.modeValue = 'live';
    this.playing = undefined;
    this.current = undefined;
  }

  get divergence(): ReplayDivergence | undefined {
    return this.firstDivergence;
  }

  private reset(seed: number): void {
    this.held = false;
    this.generator = mersenne(seed);
    this.current = undefined;
    this.cursor = 0;
    this.pending = undefined;
    this.renderSteps = 0;
    this.recordedSeconds = 0;
    this.firstDivergence = undefined;
  }

  // ===== The world's side =====

  /**
   * Whether the world takes a step it is asked for: while a log plays or the steps are taken
   * over, only the steps its driver takes (`drive`, `step`), never those of the application's
   * own loop.
   */
  admits(): boolean {
    return (this.modeValue !== 'play' && !this.takenOver) || this.driving;
  }

  /**
   * Whether a driver takes the world's steps, at whatever pace it can: what runs in real time (the
   * audio device) cannot keep with them.
   */
  get driven(): boolean {
    return this.modeValue === 'play' || this.takenOver;
  }

  /**
   * Takes the world's steps over from the application's loop, for a driver that steps it
   * itself (`step`) whatever the mode: the loop's steps are refused until the returned release.
   */
  takeOver(): () => void {
    if (this.takenOver) throw new Error('[replay] the steps are already taken over');
    this.takenOver = true;
    return () => {
      this.takenOver = false;
    };
  }

  /** Takes a step through `run` (which calls the world's update) as the driver. */
  async step(run: () => Promise<void>): Promise<void> {
    this.driving = true;
    try {
      await run();
    } finally {
      this.driving = false;
    }
  }

  /** A step begins (World.updateLogic / updateRender). */
  beginStep(kind: 'logic' | 'render', dt: number): void {
    if (this.modeValue === 'record') {
      const step: StepEntry = { k: kind, dt };
      this.current = step;
      this.recording!.entries.push(step);
      if (kind === 'render') this.recordedSeconds += dt;
    } else if (this.modeValue === 'play') {
      const entry = this.pending;
      this.pending = undefined;
      if (!entry || entry.k !== kind || entry.dt !== dt) {
        throw new Error(`[replay] the world took a ${kind} step of ${dt} s the log does not have`);
      }
      this.current = entry;
    }
  }

  /** A render step ended with the world in the state `digest` fingerprints. */
  endRenderStep(digest: number): void {
    const step = this.current;
    if (!step || step.k !== 'render') return;
    if (this.modeValue === 'record') {
      step.digest = digest;
    } else if (
      this.modeValue === 'play' &&
      step.digest !== undefined &&
      step.digest !== digest &&
      !this.firstDivergence
    ) {
      this.firstDivergence = {
        renderStep: this.renderSteps,
        recorded: step.digest,
        played: digest,
      };
    }
    this.renderSteps++;
  }

  // ===== A system's side =====

  /**
   * Whether this step takes the result of `channel` (a system's asynchronous work). Recording,
   * the system answers itself (`available`, whether its result is in) and the answer is logged;
   * playing, the log answers, and the system waits for its result before it takes it.
   */
  arrived(channel: string, available: boolean): boolean {
    const step = this.current;
    if (this.modeValue === 'play') return step?.arrived?.includes(channel) ?? false;
    if (this.modeValue === 'record' && available && step) {
      (step.arrived ??= []).push(channel);
    }
    return available;
  }

  /**
   * Names an asynchronous channel and how to wait for its result: a played step that took it
   * is taken only once `settle` resolves (`drive` waits for it).
   */
  defineChannel(channel: string, settle: () => Promise<void>): () => void {
    this.channels.set(channel, settle);
    return () => this.channels.delete(channel);
  }

  /** The player's input goes to `target` (Input3DSystem); played inputs are delivered there. */
  setInputTarget(target: ((action: InputAction) => void) | undefined): void {
    this.inputTarget = target;
  }

  /** The player made `action`: logged when recording. Played, the log's actions arrive instead. */
  input(action: InputAction): void {
    if (this.modeValue === 'record') this.recording!.entries.push({ k: 'input', action });
  }

  /** Whether the player's own devices are listened to: not while a log plays. */
  get takesDeviceInput(): boolean {
    return this.modeValue !== 'play' && !this.held;
  }

  /** An application operation that changes the run, applied through `run` and its name. */
  defineCommand<A extends unknown[]>(name: string, run: (...args: A) => void): () => void {
    this.commands.set(name, run as (...args: unknown[]) => void);
    return () => this.commands.delete(name);
  }

  /** Runs the command `name` now, logged when recording. Ignored while a log plays or held. */
  command(name: string, ...args: unknown[]): void {
    if (this.modeValue === 'play' || this.held) return;
    const run = this.commands.get(name);
    if (!run) throw new Error(`[replay] no command "${name}"`);
    if (this.modeValue === 'record') this.recording!.entries.push({ k: 'command', name, args });
    run(...args);
  }

  // ===== The driver's side =====

  /**
   * The log's next entry, undefined at its end. A step is the one the world must take next
   * (the driver calls its update with the entry's delta); an input or a command the driver
   * delivers.
   */
  next(): ReplayEntry | undefined {
    const log = this.playing;
    if (!log || this.cursor >= log.entries.length) return undefined;
    const entry = log.entries[this.cursor++];
    if (entry.k === 'logic' || entry.k === 'render') this.pending = entry;
    return entry;
  }

  /**
   * Takes the step `entry` (the one `next` returned) through `run`, which calls the world's
   * update with its delta, once every result it takes is in.
   */
  async drive(entry: StepEntry, run: () => Promise<void>): Promise<void> {
    await this.settle(entry);
    await this.step(run);
  }

  /**
   * Resolves once every channel's result is in. Called right before `record` or `play` (with no
   * step between), so both start with each channel's last result in and not yet taken.
   */
  async settleChannels(): Promise<void> {
    for (const settle of this.channels.values()) await settle();
  }

  /** Resolves once every result the step `entry` takes is in. */
  private async settle(entry: StepEntry): Promise<void> {
    for (const channel of entry.arrived ?? []) {
      const settle = this.channels.get(channel);
      if (!settle) throw new Error(`[replay] the log takes a channel "${channel}" nobody defines`);
      await settle();
    }
  }

  /** How far the driver is through the log: entries taken, of all. */
  get progress(): { done: number; total: number } {
    return { done: this.cursor, total: this.playing?.entries.length ?? 0 };
  }

  /** Delivers a logged input or command, as the driver meets it in the log. */
  deliver(entry: Extract<ReplayEntry, { k: 'input' | 'command' }>): void {
    if (entry.k === 'input') {
      this.inputTarget?.(entry.action);
      return;
    }
    const run = this.commands.get(entry.name);
    if (!run) throw new Error(`[replay] the log runs a command "${entry.name}" nobody defines`);
    run(...entry.args);
  }
}
