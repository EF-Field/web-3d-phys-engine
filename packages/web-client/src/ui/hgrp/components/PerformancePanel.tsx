import { SegmentedControl, Select, Tooltip } from '@radix-ui/themes';
import { gpuTimingSettings } from '@renderer/frame/gpuTimings';
import { useEffect } from 'react';
import type { TickTime } from '../../../game/tickWindow';
import { healthOf, LOGIC_BUDGET_MS } from '../performance';
import { PROP_RATES, type PropRate } from '@ecs/systems/physics/props/protocol';
import {
  FRAME_CAPS,
  type FrameCap,
  PIXEL_RATIOS,
  type PixelRatio,
  setFrameCap,
  setPhysicsRate,
  setPixelRatio,
} from '../store';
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
      <PixelRatioSwitch />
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

function PixelRatioSwitch() {
  const t = useMessages().performance;
  const ratio = useWorkbench((state) => state.layout.pixelRatio);
  const label = (option: PixelRatio) =>
    option === 0 ? t.pixelRatioDevice(window.devicePixelRatio || 1) : `${option}×`;
  return (
    <Tooltip content={t.pixelRatioHint}>
      <div className="hgrp-performance-row">
        <span className="hgrp-performance-label">{t.pixelRatio}</span>
        <Select.Root
          size="1"
          value={String(ratio)}
          onValueChange={(value) => setPixelRatio(Number(value) as PixelRatio)}
        >
          <Select.Trigger aria-label={t.pixelRatio} />
          <Select.Content position="popper">
            {PIXEL_RATIOS.map((option) => (
              <Select.Item key={option} value={String(option)}>
                {label(option)}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
      </div>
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
  return <TickRow label={t.logic} hint={t.logicHint} time={logic} budget={LOGIC_BUDGET_MS} />;
}

function PhysicsRow() {
  const t = useMessages().performance;
  const physics = usePerformance((view) => view.physics);
  if (!physics) return null;
  return (
    <>
      <PhysicsRateSwitch />
      <TickRow
        label={t.physics}
        hint={t.physicsHint(physics.piles, physics.bodies, physics.world, physics.droppedMs)}
        ms={physics.callMs}
        budget={physics.budgetMs}
        idle={physics.idle ? t.physicsIdle : undefined}
      />
    </>
  );
}

function PhysicsRateSwitch() {
  const t = useMessages().performance;
  const rate = useWorkbench((state) => state.layout.physicsRate);
  return (
    <Tooltip content={t.physicsRateHint}>
      <div className="hgrp-performance-row">
        <span className="hgrp-performance-label">{t.physicsRate}</span>
        <SegmentedControl.Root
          size="1"
          value={String(rate)}
          onValueChange={(value) => setPhysicsRate(Number(value) as PropRate)}
          aria-label={t.physicsRate}
        >
          {PROP_RATES.map((option) => (
            <SegmentedControl.Item key={option} value={String(option)}>
              {t.hz(option)}
            </SegmentedControl.Item>
          ))}
        </SegmentedControl.Root>
      </div>
    </Tooltip>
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
