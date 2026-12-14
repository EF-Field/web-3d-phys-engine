import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { PropWorldSystem } from '@ecs/systems/physics/props/PropWorldSystem';
import type { WebGPURenderSystem } from '@ecs/systems/rendering/WebGPURenderSystem';
import { latestGPUTimings } from '@renderer/frame/gpuTimings';
import type { TickTime } from '../../game/tickWindow';
import { frameSampleStore } from './frameSample';
import { getWorkbenchLoop, getWorkbenchWorld } from './store';

// A logic tick is budgeted at 30 Hz: its budget does not follow the render cap
export const LOGIC_BUDGET_MS = 1000 / 30;

export type Health = 'good' | 'warn' | 'bad';

/** Within 70% of its budget a tick is healthy, up to the budget it is tight, past it over. */
export function healthOf(ms: number, budgetMs: number): Health {
  if (ms <= budgetMs * 0.7) return 'good';
  return ms <= budgetMs ? 'warn' : 'bad';
}

export interface PerformanceView {
  fps: number;
  // ms a rendered frame may take: the cap's interval, or the display's refresh without a cap
  renderBudgetMs: number;
  // The render systems on the main thread, extraction included
  render: TickTime;
  // render() to its submit: the passes' prepare and encode
  submitMs: number;
  // GPU time of the passes, first begin to last end, and each pass's, slowest first
  gpuMs: number | undefined;
  gpuPasses: readonly (readonly [string, number])[];
  logic: TickTime;
  // The prop worker's last call, and its parts; undefined without the prop simulation
  physics:
    | {
        callMs: number;
        // Wall ms the call's ticks take to come due: a longer call leaves the props behind
        budgetMs: number;
        // Simulated ms dropped at the last call, the simulation being behind
        droppedMs: number;
        // Time stopped: no call goes out
        idle: boolean;
        piles: number;
        bodies: number;
        world: number;
      }
    | undefined;
}

const NO_TIME: TickTime = { mean: 0, peak: 0 };

function read(): PerformanceView {
  const loop = getWorkbenchLoop();
  const world = getWorkbenchWorld();
  const cap = loop?.getRenderFrameRate() ?? 0;
  const props = world?.getSystem<PropWorldSystem>(
    PropWorldSystem.systemName,
    SystemPriorities.RENDER,
  );
  const renderer = world?.getSystem<WebGPURenderSystem>(
    'WebGPURenderSystem',
    SystemPriorities.RENDER,
  );
  const round = (ms: number) => Math.round(ms * 10) / 10;
  const time = (window: TickTime | undefined): TickTime =>
    window ? { mean: round(window.mean), peak: round(window.peak) } : NO_TIME;
  const gpu = latestGPUTimings();
  return {
    fps: Math.round(loop?.takeFrameRate() ?? 0),
    renderBudgetMs: cap > 0 ? 1000 / cap : (loop?.getRefreshInterval() ?? 1000 / 60),
    render: time(loop?.renderTime.take()),
    submitMs: round(renderer?.submitMs ?? 0),
    gpuMs: gpu ? round(gpu.span) : undefined,
    gpuPasses: gpu
      ? Object.entries(gpu.passes)
          .map(([pass, ms]) => [pass, round(ms)] as const)
          .sort((a, b) => b[1] - a[1])
      : [],
    logic: time(loop?.logicTime.take()),
    physics: props
      ? {
          callMs: round(props.callMs),
          budgetMs: round(props.budgetMs > 0 ? props.budgetMs : 1000 / props.rate),
          droppedMs: round(props.dropped * 1000),
          idle: world?.isTimeStopped() ?? false,
          piles: round(props.phases.piles),
          bodies: round(props.phases.bodies),
          world: round(props.phases.world),
        }
      : undefined,
  };
}

// Twice a second
export const performanceView = frameSampleStore(read, { intervalMs: 500 });
