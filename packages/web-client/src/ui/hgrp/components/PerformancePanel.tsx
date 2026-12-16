import { IconButton, Tooltip } from '@radix-ui/themes';
import { gpuTimingSettings } from '@renderer/frame/gpuTimings';
import { Check, ChevronDown, ChevronRight, Copy } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import type { TickTime } from '../../../game/tickWindow';
import { healthOf, LOGIC_BUDGET_MS, performanceReport, performanceView } from '../performance';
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
        <CopyReport />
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

// How long the button shows that the copy was made
const COPIED_MS = 1500;

function CopyReport() {
  const t = useMessages().performance;
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const label = copied ? t.copied : t.copy;
  return (
    <Tooltip content={label}>
      <IconButton
        size="1"
        variant="ghost"
        color="gray"
        aria-label={label}
        onClick={() => {
          void navigator.clipboard
            .writeText(performanceReport(performanceView.getState()))
            .then(() => setCopied(true));
        }}
      >
        {copied ? <Check size={13} /> : <Copy size={13} />}
      </IconButton>
    </Tooltip>
  );
}

// Each pass's share of the GPU's frame, slowest first
function GPUPasses() {
  const passes = usePerformance((view) => view.gpuPasses);
  const most = Math.max(...passes.map(([, ms]) => ms), 0.1);
  return (
    <div className="hgrp-performance-passes">
      {passes.map(([pass, ms]) => (
        <div key={pass} className="hgrp-performance-pass">
          <span className="hgrp-performance-pass-bar" style={{ width: `${(100 * ms) / most}%` }} />
          <span className="hgrp-performance-label">{pass}</span>
          <span>{ms.toFixed(1)} ms</span>
        </div>
      ))}
    </div>
  );
}

function RenderRows() {
  const t = useMessages().performance;
  const budget = usePerformance((view) => view.renderBudgetMs);
  const render = usePerformance((view) => view.render);
  const submitMs = usePerformance((view) => view.submitMs);
  const gpuMs = usePerformance((view) => view.gpuMs);
  const [open, setOpen] = useState(false);
  return (
    <>
      <TickRow label={t.render} hint={t.renderHint} time={render} budget={budget} />
      <TickRow label={t.submit} hint={t.submitHint} ms={submitMs} budget={budget} />
      {gpuMs !== undefined && (
        <>
          <button
            type="button"
            className="hgrp-performance-toggle"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <TickRow
              label={
                <>
                  {t.gpu}
                  {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                </>
              }
              hint={t.gpuHint}
              ms={gpuMs}
              budget={budget}
            />
          </button>
          {open && <GPUPasses />}
        </>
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
      hint={t.physicsHint(
        physics.piles,
        physics.bodies,
        physics.shards,
        physics.world,
        physics.droppedMs,
      )}
      ms={physics.callMs}
      budget={physics.budgetMs}
      idle={physics.idle ? t.physicsIdle : undefined}
    />
  );
}

type TickRowProps = { label: ReactNode; hint: string; budget: number; idle?: string } & (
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
