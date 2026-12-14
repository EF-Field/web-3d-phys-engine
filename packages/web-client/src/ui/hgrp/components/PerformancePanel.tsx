import { Tooltip } from '@radix-ui/themes';
import { gpuTimingSettings } from '@renderer/frame/gpuTimings';
import { useEffect } from 'react';
import type { TickTime } from '../../../game/tickWindow';
import { healthOf, LOGIC_BUDGET_MS } from '../performance';
import { usePerformance } from './hooks';
import { useMessages } from './messages';

/** The frame rate, and how long each tick takes against its budget. */
export function PerformancePanel() {
  // GPU pass timing resolves and maps a buffer every frame: on only while the panel shows
  useEffect(() => {
    const timing = gpuTimingSettings.enabled;
    gpuTimingSettings.enabled = true;
    return () => {
      gpuTimingSettings.enabled = timing;
    };
  }, []);
  return (
    <div className="hgrp-performance hgrp-glass-panel">
      <div className="hgrp-performance-head">
        <FrameRate />
      </div>
      <RenderRows />
      <LogicRow />
      <PhysicsRow />
    </div>
  );
}

function FrameRate() {
  const t = useMessages().performance;
  const fps = usePerformance((view) => view.fps);
  return <span className="hgrp-performance-fps">{t.fps(fps)}</span>;
}

function RenderRows() {
  const t = useMessages().performance;
  const budget = usePerformance((view) => view.renderBudgetMs);
  const render = usePerformance((view) => view.render);
  const submitMs = usePerformance((view) => view.submitMs);
  const gpuMs = usePerformance((view) => view.gpuMs);
  const passes = usePerformance((view) =>
    view.gpuPasses.map(([pass, ms]) => `${pass} ${ms.toFixed(1)}`).join(', '),
  );
  return (
    <>
      <TickRow label={t.render} hint={t.renderHint} time={render} budget={budget} />
      <TickRow label={t.submit} hint={t.submitHint} ms={submitMs} budget={budget} />
      {gpuMs !== undefined && (
        <TickRow
          label={t.gpu}
          hint={passes ? `${t.gpuHint} (${passes} ms)` : t.gpuHint}
          ms={gpuMs}
          budget={budget}
        />
      )}
    </>
  );
}

function LogicRow() {
  const t = useMessages().performance;
  const logic = usePerformance((view) => view.logic);
  return <TickRow label={t.logic} hint={t.logicHint} time={logic} budget={LOGIC_BUDGET_MS} />;
}

function PhysicsRow() {
  const t = useMessages().performance;
  const physics = usePerformance((view) => view.physics);
  if (!physics) return null;
  return (
    <TickRow
      label={t.physics}
      hint={t.physicsHint(physics.piles, physics.bodies, physics.world, physics.droppedMs)}
      ms={physics.callMs}
      budget={physics.budgetMs}
      idle={physics.idle ? t.physicsIdle : undefined}
    />
  );
}

type TickRowProps = { label: string; hint: string; budget: number; idle?: string } & (
  | { time: TickTime; ms?: never }
  | { ms: number; time?: never }
);

function TickRow({ label, hint, budget, time, ms, idle }: TickRowProps) {
  const t = useMessages().performance;
  const mean = time ? time.mean : ms;
  if (idle !== undefined) {
    return (
      <Tooltip content={hint}>
        <div className="hgrp-performance-row">
          <span className="hgrp-health hgrp-health--good" />
          <span className="hgrp-performance-label">{label}</span>
          <span className="hgrp-performance-ms">{idle}</span>
        </div>
      </Tooltip>
    );
  }
  return (
    <Tooltip content={`${hint}. ${t.budget(budget)}`}>
      <div className="hgrp-performance-row">
        <span className={`hgrp-health hgrp-health--${healthOf(mean, budget)}`} />
        <span className="hgrp-performance-label">{label}</span>
        <span className="hgrp-performance-ms">
          {mean.toFixed(1)}
          {time && <span className="hgrp-performance-peak"> / {time.peak.toFixed(1)}</span>} ms
        </span>
      </div>
    </Tooltip>
  );
}
