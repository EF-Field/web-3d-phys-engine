import { SegmentedControl, Tooltip } from '@radix-ui/themes';
import { gpuTimingSettings } from '@renderer/frame/gpuTimings';
import { useEffect } from 'react';
import type { TickTime } from '../../../game/tickWindow';
import { healthOf, PHYSICS_BUDGET_MS } from '../performance';
import { FRAME_CAPS, type FrameCap, setFrameCap } from '../store';
import { usePerformance, useWorkbench } from './hooks';
import { useMessages } from './messages';

/** The frame rate, its cap, and how long each tick takes against its budget. */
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
        <FrameCapSwitch />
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

function FrameCapSwitch() {
  const t = useMessages().performance;
  const cap = useWorkbench((state) => state.layout.frameCap);
  return (
    <Tooltip content={t.cap}>
      <SegmentedControl.Root
        size="1"
        value={String(cap)}
        onValueChange={(value) => setFrameCap(Number(value) as FrameCap)}
        aria-label={t.cap}
      >
        {FRAME_CAPS.map((option) => (
          <SegmentedControl.Item
            key={option}
            value={String(option)}
            title={option === 0 ? t.capDisplayHint : undefined}
          >
            {option === 0 ? t.capDisplay : option}
          </SegmentedControl.Item>
        ))}
      </SegmentedControl.Root>
    </Tooltip>
  );
}

function RenderRows() {
  const t = useMessages().performance;
  const budget = usePerformance((view) => view.renderBudgetMs);
  const render = usePerformance((view) => view.render);
  const submitMs = usePerformance((view) => view.submitMs);
  const gpuMs = usePerformance((view) => view.gpuMs);
  return (
    <>
      <TickRow label={t.render} hint={t.renderHint} time={render} budget={budget} />
      <TickRow label={t.submit} hint={t.submitHint} ms={submitMs} budget={budget} />
      {gpuMs !== undefined && <TickRow label={t.gpu} hint={t.gpuHint} ms={gpuMs} budget={budget} />}
    </>
  );
}

function LogicRow() {
  const t = useMessages().performance;
  const logic = usePerformance((view) => view.logic);
  return <TickRow label={t.logic} hint={t.logicHint} time={logic} budget={PHYSICS_BUDGET_MS} />;
}

function PhysicsRow() {
  const t = useMessages().performance;
  const physics = usePerformance((view) => view.physics);
  if (!physics) return null;
  return (
    <TickRow
      label={t.physics}
      hint={t.physicsHint(physics.piles, physics.bodies, physics.world)}
      ms={physics.callMs}
      budget={PHYSICS_BUDGET_MS}
    />
  );
}

type TickRowProps = { label: string; hint: string; budget: number } & (
  | { time: TickTime; ms?: never }
  | { ms: number; time?: never }
);

function TickRow({ label, hint, budget, time, ms }: TickRowProps) {
  const t = useMessages().performance;
  const mean = time ? time.mean : ms;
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
