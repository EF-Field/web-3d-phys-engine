import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { PropWorldSystem } from '@ecs/systems/physics/props/main/PropWorldSystem';
import type { WebGPURenderSystem } from '@ecs/systems/rendering/WebGPURenderSystem';
import { latestGPUTimings } from '@renderer/frame/gpuTimings';
import type { TickTime } from '../../game/tickWindow';
import { frameSampleStore } from './frameSample';
import { getWorkbenchLoop, getWorkbenchWorld, stageAir } from './store';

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
  // Pixels the scene is rendered at
  renderSize: string;
  // GPU time of the passes, first begin to last end, and what each pass adds, slowest first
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
        shards: number;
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
    renderSize: renderer?.getRenderSize().join('×') ?? '',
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
          piles: round(props.phases.modules),
          bodies: round(props.phases.bodies),
          shards: round(props.phases.shards),
          world: round(props.phases.world),
        }
      : undefined,
  };
}

/** The readings as plain text, to be pasted elsewhere: one a line, the GPU's passes in columns. */
export function performanceReport(view: PerformanceView): string {
  const ms = (value: number) => `${value.toFixed(1)} ms`;
  const tick = ({ mean, peak }: TickTime) => `${ms(mean)} (peak ${ms(peak)})`;
  const { physics } = view;
  const air = stageAir();
  const lines: [string, string][] = [
    ['fps', String(view.fps)],
    ['render size', view.renderSize],
    ['frame budget', ms(view.renderBudgetMs)],
    ['render (cpu)', tick(view.render)],
    ['submit (cpu)', ms(view.submitMs)],
    ['logic (cpu)', tick(view.logic)],
  ];
  if (physics) {
    lines.push([
      'physics (worker)',
      physics.idle
        ? 'idle'
        : `${ms(physics.callMs)} (piles ${physics.piles}, bodies ${physics.bodies}, shards ${physics.shards}, rapier ${physics.world}, dropped ${physics.droppedMs})`,
    ]);
  }
  lines.push([
    'air grid',
    air.airMomentum
      ? `cell ${air.airCell} m, extent ${air.airExtent} m, height ${air.airHeight} m, fog ${air.airFog} g/m³`
      : 'off',
  ]);
  if (view.gpuMs !== undefined) lines.push(['gpu', ms(view.gpuMs)]);
  for (const [pass, value] of view.gpuPasses) lines.push([`  ${pass}`, ms(value)]);
  const width = Math.max(...lines.map(([label]) => label.length)) + 2;
  return lines.map(([label, value]) => label.padEnd(width) + value).join('\n');
}

// Twice a second
export const performanceView = frameSampleStore(read, { intervalMs: 500 });
