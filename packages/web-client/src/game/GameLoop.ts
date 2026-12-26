import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { World } from '@ecs/core/ecs/World';
import { PerformanceSystem } from '@ecs/systems/core/PerformanceSystem';
import { framesPresented } from '@renderer/frame/presented';
import { TickWindow } from './tickWindow';

/**
 * GameLoop class that manages the main game loop
 * This class handles the game's main loop, including logic updates and rendering
 * Performance monitoring and time step management is now handled by PerformanceSystem
 */
export class GameLoop {
  private isRunning: boolean = false;
  // A caller outside the loop advances the frames itself (a still capture): start() leaves the
  // live rAF and logic timers off.
  private manual: boolean = false;
  private lastTime: number = 0;
  private renderTickId: number = 0;
  private logicTimerId: NodeJS.Timeout | null = null;
  private speedMultiplier: number = 1; // Add speed multiplier. 1x, 2x, 4x

  /**
   * Logic frame rate (updates per second)
   * Controls how often the game logic updates per second
   * Can be modified to change logic update frequency
   */
  private logicFrameRate: number = 60;

  /**
   * Render frame rate (frames per second)
   * Controls how often the game renders per second
   * Can be modified to change render update frequency
   * If set to 0 or less, every animation frame renders (the display's rate)
   */
  private renderFrameRate: number = 0;
  // performance.now() ms at which the next capped frame is due
  private nextRenderAt = 0;
  // The display's refresh interval: the shortest gap between animation frames over a second
  private refreshMs = 1000 / 60;
  private refreshProbe = { since: 0, previous: 0, shortest: Infinity };

  private presentedProbe = { at: 0, frames: 0, rate: 0 };

  /** Milliseconds each logic tick took (World.updateLogic). */
  readonly logicTime = new TickWindow();
  /** Milliseconds the render systems took each rendered frame (World.updateRender). */
  readonly renderTime = new TickWindow();

  // Fixed time step for logic updates (now managed by PerformanceSystem)
  private fixedTimeStep: number = 1 / this.logicFrameRate;
  private accumulator: number = 0;
  private readonly maxAccumulator: number = 0.2; // Cap accumulator to prevent spiral of death

  // Frame time limiting
  private readonly maxFrameTime: number = 0.1; // Maximum time (in seconds) for a single logic frame
  private readonly maxFramesToSkip: number = 3; // Maximum number of frames to skip in one update

  private performanceSystem: PerformanceSystem | null = null;

  private get currentTimeStep(): number {
    if (this.performanceSystem) {
      return this.performanceSystem.getCurrentTimeStep();
    }
    const performanceSystem = this.world.getSystem<PerformanceSystem>(
      'PerformanceSystem',
      SystemPriorities.PERFORMANCE,
    );
    this.performanceSystem = performanceSystem;
    return performanceSystem?.getCurrentTimeStep() ?? this.fixedTimeStep;
  }

  constructor(private world: World) {
    this.performanceSystem = this.world.getSystem<PerformanceSystem>(
      'PerformanceSystem',
      SystemPriorities.PERFORMANCE,
    );
  }

  /** Stills advance frames themselves; the live loop stays off until manual is cleared. */
  setManual(manual: boolean): void {
    this.manual = manual;
    if (manual) this.stop();
  }

  start(): void {
    if (this.isRunning || this.manual) return;

    this.isRunning = true;
    this.lastTime = performance.now();
    this.accumulator = 0;

    try {
      // Start logic update loop
      this.startLogicTick();
      // Start render loop
      this.startRenderTick();
    } catch (error) {
      console.error('Failed to start game loop:', error);
      this.stop();
    }
  }

  stop(): void {
    if (!this.isRunning) return;

    this.isRunning = false;

    if (this.logicTimerId) {
      clearTimeout(this.logicTimerId);
      this.logicTimerId = null;
    }
    cancelAnimationFrame(this.renderTickId);
    this.renderTickId = 0;
  }

  setSpeedMultiplier(multiplier: number): void {
    this.speedMultiplier = multiplier;
    // The fixedTimeStep is now managed by setLogicFrameRate
  }

  setLogicFrameRate(rate: number): void {
    /**
     * Set the logic update frame rate (updates per second)
     * @param rate New logic frame rate
     */
    this.logicFrameRate = rate;
    this.fixedTimeStep = 1 / this.logicFrameRate;
    if (this.logicTimerId) {
      clearTimeout(this.logicTimerId);
      this.startLogicTick();
    }
  }

  setRenderFrameRate(rate: number): void {
    /**
     * Set the render frame rate (frames per second)
     * @param rate New render frame rate (0 or less = uncapped, uses requestAnimationFrame)
     */
    this.renderFrameRate = rate;
    this.nextRenderAt = 0;
  }

  /** Frames submitted per second since the last call; the last rate when called again at once. */
  takeFrameRate(): number {
    const probe = this.presentedProbe;
    const now = performance.now();
    const frames = framesPresented();
    if (now - probe.at >= 100) {
      if (probe.at > 0) probe.rate = ((frames - probe.frames) * 1000) / (now - probe.at);
      probe.at = now;
      probe.frames = frames;
    }
    return probe.rate;
  }

  /** The display's refresh interval in ms, as the animation frames measure it. */
  getRefreshInterval(): number {
    return this.refreshMs;
  }

  private startLogicTick(): void {
    const tick = async () => {
      if (!this.isRunning) return;

      await this.updateLogic();

      // Use logicFrameRate to control logic update interval
      const interval = Math.max(1, Math.floor((1 / this.logicFrameRate) * 1000));
      this.logicTimerId = setTimeout(tick, interval);
    };

    tick();
  }

  private async updateLogic(): Promise<void> {
    if (!this.isRunning) return;

    const frameStartTime = performance.now();
    let framesProcessed = 0;

    // Process accumulated time
    while (this.accumulator >= this.currentTimeStep && framesProcessed < this.maxFramesToSkip) {
      // Update logic with current time step
      const tickStart = performance.now();
      await this.world.updateLogic(this.currentTimeStep);
      this.logicTime.add(performance.now() - tickStart);

      // Check if frame took too long
      const frameTime = (performance.now() - frameStartTime) / 1000;
      if (frameTime > this.maxFrameTime) {
        // If frame took too long, break the loop
        console.warn(`Logic frame took too long: ${frameTime.toFixed(3)}s`);
        break;
      }

      this.accumulator -= this.currentTimeStep;
      framesProcessed++;
    }

    // If we still have accumulated time but hit the frame limit,
    // adjust the accumulator to prevent spiral of death
    if (this.accumulator > this.maxAccumulator) {
      this.accumulator = this.maxAccumulator;
    }
  }

  private startRenderTick(): void {
    this.renderTickId = requestAnimationFrame(this.renderFrame);
  }

  private readonly renderFrame = (frameTime: number): void => {
    if (!this.isRunning) return;
    this.renderTickId = requestAnimationFrame(this.renderFrame);
    this.probeRefresh(frameTime);

    // A cap renders on the refresh nearest each due time, so on any display the frames average
    // the capped rate; half a refresh of slack draws a frame due between two at the earlier one
    if (this.renderFrameRate > 0) {
      if (frameTime < this.nextRenderAt - this.refreshMs / 2) return;
      this.nextRenderAt = Math.max(this.nextRenderAt + 1000 / this.renderFrameRate, frameTime);
    }

    const currentTime = performance.now();
    const deltaTime = (currentTime - this.lastTime) / 1000; // Convert to seconds
    this.lastTime = currentTime;

    // Accumulate time for logic updates
    this.accumulator += deltaTime;

    // Render update (variable time step). Its systems run one microtask after another, all
    // before this task ends, so the promise settles with the last of them
    void this.world
      .updateRender(deltaTime)
      .then(() => this.renderTime.add(performance.now() - currentTime));
  };

  private probeRefresh(frameTime: number): void {
    const probe = this.refreshProbe;
    if (probe.previous > 0) probe.shortest = Math.min(probe.shortest, frameTime - probe.previous);
    probe.previous = frameTime;
    if (frameTime - probe.since < 1000) return;
    if (Number.isFinite(probe.shortest) && probe.shortest > 0) this.refreshMs = probe.shortest;
    probe.since = frameTime;
    probe.shortest = Infinity;
  }

  getFixedTimeStep(): number {
    return this.fixedTimeStep;
  }

  /**
   * Get the current logic frame rate
   */
  getLogicFrameRate(): number {
    return this.logicFrameRate;
  }

  /**
   * Get the current render frame rate
   */
  getRenderFrameRate(): number {
    return this.renderFrameRate;
  }
}
