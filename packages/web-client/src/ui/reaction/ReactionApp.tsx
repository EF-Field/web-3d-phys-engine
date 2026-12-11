import { Popover, Theme } from '@radix-ui/themes';
import { Command } from 'cmdk';
import { FlaskConical, Pause, Play, RotateCcw, Search, X } from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import {
  NEIGHBOURS,
  REACTION_SETTINGS,
  SCENARIOS,
  SPECIMENS,
  type ReactionControls,
  type ReactionSetting,
  type ReactionSettings,
} from '../../stages/reactionScenario';
import { LazyAccordion, SliderField } from '../hgrp/components/ControlFields';
import { ParamFields } from '../hgrp/components/ParamFields';
import { AirSlice } from './AirSlice';

// The schema's labels are the display text already
const NO_LABELS = {};
const TIME_SCALES = [1, 10, 60, 300] as const;
// ms between readouts of the running experiment, and the most points the trace keeps
const SAMPLE_MS = 200;
const TRACE_POINTS = 600;

interface Props {
  controls: ReactionControls;
}

export function ReactionApp({ controls }: Props) {
  const open = useStore(controls.store, (s) => s.panelOpen);
  return (
    <Theme appearance="dark" accentColor="amber" hasBackground={false}>
      {open ? (
        <div className="reaction-panel">
          <header className="reaction-header">
            <FlaskConical size={15} />
            <span>反应实验台</span>
            <button
              type="button"
              className="reaction-icon-button"
              title="收起（P）"
              onClick={controls.togglePanel}
            >
              <X size={14} />
            </button>
          </header>
          <ScenarioPicker controls={controls} />
          <Transport controls={controls} />
          <TemperatureTrace controls={controls} />
          <AirSlice controls={controls} />
          <Sections controls={controls} />
        </div>
      ) : (
        <button type="button" className="reaction-reopen" onClick={controls.togglePanel}>
          <FlaskConical size={14} /> 实验台（P）
        </button>
      )}
    </Theme>
  );
}

const ScenarioPicker = memo(function ScenarioPicker({ controls }: Props) {
  const { scenario, modified } = useStore(
    controls.store,
    useShallow((s) => ({ scenario: s.scenario, modified: s.modified })),
  );
  const [open, setOpen] = useState(false);
  const current = SCENARIOS.find((s) => s.id === scenario);
  const groups = [...new Set(SCENARIOS.map((s) => s.group))];
  return (
    <div className="reaction-scenario">
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger>
          <button type="button" className="hgrp-clip-trigger reaction-wide-trigger">
            <span className="hgrp-clip-trigger-name">
              {current ? current.title : '选择一个实验…'}
              {current && modified ? ' · 已改动' : ''}
            </span>
            <Search size={13} />
          </button>
        </Popover.Trigger>
        <Popover.Content className="hgrp-cmdk-popover" side="left" align="start" sideOffset={10}>
          <Command loop>
            <div className="hgrp-cmdk-input-wrap">
              <Search size={14} />
              <Command.Input className="hgrp-cmdk-input" placeholder="搜索实验：冰、火、湿叶…" />
            </div>
            <Command.List className="hgrp-cmdk-list">
              <Command.Empty className="hgrp-cmdk-empty">没有匹配的实验</Command.Empty>
              {groups.map((group) => (
                <Command.Group key={group} heading={group}>
                  {SCENARIOS.filter((s) => s.group === group).map((s) => (
                    <Command.Item
                      key={s.id}
                      value={`${s.title} ${s.description} ${s.group}`}
                      className={`hgrp-cmdk-item reaction-cmdk-item${s.id === scenario ? ' active' : ''}`}
                      onSelect={() => {
                        setOpen(false);
                        controls.load(s.id);
                      }}
                    >
                      <span className="reaction-item-title">{s.title}</span>
                      <span className="reaction-item-note">{s.description}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              ))}
            </Command.List>
          </Command>
        </Popover.Content>
      </Popover.Root>
      {current && <p className="reaction-hint">观察：{current.description}</p>}
    </div>
  );
});

const Transport = memo(function Transport({ controls }: Props) {
  const { paused, timeScale } = useStore(
    controls.store,
    useShallow((s) => ({ paused: s.paused, timeScale: s.timeScale })),
  );
  const clock = useRef<HTMLSpanElement>(null);
  useSampled(controls, ({ time }) => {
    if (clock.current) clock.current.textContent = formatTime(time);
  });
  return (
    <div className="reaction-transport">
      <div className="reaction-transport-row">
        <button
          type="button"
          className="reaction-icon-button primary"
          title={paused ? '继续' : '暂停'}
          onClick={() => controls.setPaused(!paused)}
        >
          {paused ? <Play size={14} /> : <Pause size={14} />}
        </button>
        <button
          type="button"
          className="reaction-icon-button"
          title="从头再来（同样的布置）"
          onClick={controls.restart}
        >
          <RotateCcw size={14} />
        </button>
        <span className="reaction-clock" ref={clock} title="模拟时间" />
        <span className="reaction-scales">
          {TIME_SCALES.map((scale) => (
            <button
              key={scale}
              type="button"
              className={`reaction-chip${scale === timeScale ? ' active' : ''}`}
              onClick={() => controls.setTimeScale(scale)}
            >
              {scale}×
            </button>
          ))}
        </span>
      </div>
      <SliderField
        label="时间倍率"
        value={timeScale}
        min={1}
        max={600}
        step={1}
        onChange={controls.setTimeScale}
      />
    </div>
  );
});

// Reads the running experiment every SAMPLE_MS while mounted; nothing it reads enters React
function useSampled(
  controls: ReactionControls,
  read: (sample: { time: number; celsius: number }) => void,
): void {
  const reader = useRef(read);
  reader.current = read;
  useEffect(() => {
    const tick = () => reader.current(controls.sample());
    tick();
    const timer = setInterval(tick, SAMPLE_MS);
    return () => clearInterval(timer);
  }, [controls]);
}

// The specimen's temperature over simulated time: plateaus are where it melts or boils
function TemperatureTrace({ controls }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  const trace = useRef<{ time: number[]; celsius: number[] }>({ time: [], celsius: [] });
  useSampled(controls, ({ time, celsius }) => {
    const points = trace.current;
    const last = points.time.length - 1;
    if (last >= 0 && time < points.time[last]) {
      points.time.length = 0;
      points.celsius.length = 0;
    } else if (last >= 0 && time === points.time[last]) {
      return;
    }
    if (Number.isFinite(celsius)) {
      points.time.push(time);
      points.celsius.push(celsius);
      if (points.time.length > TRACE_POINTS) {
        points.time = points.time.filter((_, i) => i % 2 === 0);
        points.celsius = points.celsius.filter((_, i) => i % 2 === 0);
      }
    }
    if (label.current) {
      label.current.textContent = Number.isFinite(celsius)
        ? `${celsius.toFixed(1)} °C`
        : '已无物质';
    }
    if (canvas.current) drawTrace(canvas.current, points.time, points.celsius);
  });
  return (
    <div className="reaction-trace">
      <div className="reaction-trace-head">
        <span>样品温度</span>
        <span ref={label} className="reaction-trace-value" />
      </div>
      <canvas ref={canvas} width={620} height={180} />
    </div>
  );
}

// Reference lines a chemist reads plateaus against (°C)
const MARKS = [0, 100, 300, 1538];

function drawTrace(canvas: HTMLCanvasElement, time: number[], celsius: number[]): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);
  if (time.length < 2) return;
  let low = Math.min(...celsius);
  let high = Math.max(...celsius);
  const pad = Math.max(5, (high - low) * 0.1);
  low -= pad;
  high += pad;
  const t0 = time[0];
  const span = Math.max(time[time.length - 1] - t0, 1e-6);
  const x = (t: number) => ((t - t0) / span) * width;
  const y = (c: number) => height - ((c - low) / (high - low)) * height;
  ctx.font = '20px ui-monospace, monospace';
  ctx.lineWidth = 1;
  for (const mark of MARKS) {
    if (mark < low || mark > high) continue;
    ctx.strokeStyle = 'rgba(143, 208, 255, 0.35)';
    ctx.beginPath();
    ctx.moveTo(0, y(mark));
    ctx.lineTo(width, y(mark));
    ctx.stroke();
    ctx.fillStyle = 'rgba(143, 208, 255, 0.7)';
    ctx.fillText(`${mark} °C`, 6, y(mark) - 4);
  }
  ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
  ctx.fillText(`${high.toFixed(0)}`, width - 70, 20);
  ctx.fillText(`${low.toFixed(0)}`, width - 70, height - 6);
  ctx.strokeStyle = '#f2c21b';
  ctx.lineWidth = 3;
  ctx.beginPath();
  for (let i = 0; i < time.length; i++) {
    if (i === 0) ctx.moveTo(x(time[i]), y(celsius[i]));
    else ctx.lineTo(x(time[i]), y(celsius[i]));
  }
  ctx.stroke();
}

function formatTime(seconds: number): string {
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${Math.floor(seconds % 60)} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

// A section's fields, and the settings it shows them by
function useSettings<K extends ReactionSetting>(
  controls: ReactionControls,
  fields: readonly K[],
): Pick<ReactionSettings, K> {
  return useStore(
    controls.store,
    useShallow((s) => {
      const picked = {} as Pick<ReactionSettings, K>;
      for (const field of fields) picked[field] = s.settings[field];
      return picked;
    }),
  );
}

function Fields({
  controls,
  values,
  fields,
}: {
  controls: ReactionControls;
  values: object;
  fields: readonly ReactionSetting[];
}) {
  return (
    <ParamFields
      schema={REACTION_SETTINGS}
      values={values}
      labels={NO_LABELS}
      fields={fields}
      onChange={(name, value) => controls.set(name as ReactionSetting, value as never)}
    />
  );
}

const SETUP_FIELDS = [
  'specimen',
  'pile',
  'pileSpacing',
  'neighbour',
  'neighbourCelsius',
  'touching',
  'neighbourAbove',
  'neighbourLift',
  'floor',
] as const;
const INPUT_FIELDS = [
  'sourceOn',
  'sourceCelsius',
  'sourceContact',
  'pour',
  'pourRate',
  'pourCelsius',
  'electricOn',
  'electricKilovolts',
  'electricLead',
] as const;
const AIR_FIELDS = [
  'airCelsius',
  'wind',
  'humidity',
  'oxygen',
  'closed',
  'placedAir',
  'swingImpulse',
  'swingLift',
  'boxVolume',
  'wallLoss',
] as const;

const Setup = memo(function Setup({ controls }: Props) {
  const values = useSettings(controls, SETUP_FIELDS);
  return (
    <div className="hgrp-field-list">
      <BodyPicker
        label="样品"
        items={SPECIMENS}
        value={values.specimen}
        onChange={(id) => controls.set('specimen', id)}
      />
      <Fields
        controls={controls}
        values={values}
        fields={values.pile > 0 ? ['pile', 'pileSpacing'] : ['pile']}
      />
      <BodyPicker
        label="邻体"
        items={NEIGHBOURS}
        value={values.neighbour}
        onChange={(id) => controls.set('neighbour', id)}
      />
      {values.neighbour !== 'none' && (
        <Fields
          controls={controls}
          values={values}
          fields={[
            ...(NEIGHBOURS[values.neighbour]?.heated ? (['neighbourCelsius'] as const) : []),
            ...(values.neighbourAbove
              ? (['neighbourAbove', 'neighbourLift'] as const)
              : (['neighbourAbove', 'touching'] as const)),
          ]}
        />
      )}
      <Fields controls={controls} values={values} fields={['floor']} />
    </div>
  );
});

const Inputs = memo(function Inputs({ controls }: Props) {
  const values = useSettings(controls, INPUT_FIELDS);
  return (
    <div className="hgrp-field-list">
      <Fields
        controls={controls}
        values={values}
        fields={values.sourceOn ? ['sourceOn', 'sourceCelsius', 'sourceContact'] : ['sourceOn']}
      />
      <Fields
        controls={controls}
        values={values}
        fields={values.pour ? ['pour', 'pourRate', 'pourCelsius'] : ['pour']}
      />
      <Fields
        controls={controls}
        values={values}
        fields={
          values.electricOn ? ['electricOn', 'electricKilovolts', 'electricLead'] : ['electricOn']
        }
      />
    </div>
  );
});

const Air = memo(function Air({ controls }: Props) {
  const values = useSettings(controls, AIR_FIELDS);
  return (
    <div className="hgrp-field-list">
      <Fields
        controls={controls}
        values={values}
        fields={
          values.closed
            ? ['closed', 'boxVolume', 'wallLoss', 'airCelsius', 'humidity', 'oxygen', 'wind']
            : values.placedAir
              ? [
                  'closed',
                  'placedAir',
                  'swingImpulse',
                  'swingLift',
                  'airCelsius',
                  'humidity',
                  'oxygen',
                  'wind',
                ]
              : ['closed', 'placedAir', 'airCelsius', 'humidity', 'oxygen', 'wind']
        }
      />
      {values.placedAir && !values.closed && (
        <button type="button" className="reaction-chip" onClick={controls.swing}>
          挥一下
        </button>
      )}
      <p className="reaction-hint">
        {values.closed
          ? '箱内空气有限：温度、湿度、氧气随反应变化，上面的值是初值'
          : '开放空气：无限大的库，始终保持上面的值'}
      </p>
    </div>
  );
});

const Sections = memo(function Sections({ controls }: Props) {
  const [sections] = useState(() => [
    {
      id: 'setup',
      title: '布置',
      badge: '改动即重开',
      defaultOpen: true,
      render: () => <Setup controls={controls} />,
    },
    {
      id: 'inputs',
      title: '输入：热源、水、电',
      badge: '实时',
      defaultOpen: true,
      render: () => <Inputs controls={controls} />,
    },
    {
      id: 'air',
      title: '环境：空气',
      defaultOpen: true,
      render: () => <Air controls={controls} />,
    },
  ]);
  return <LazyAccordion sections={sections} />;
});

interface PickerItem {
  label: string;
  description: string;
}

function BodyPicker({
  label,
  items,
  value,
  onChange,
}: {
  label: string;
  items: Readonly<Record<string, PickerItem>>;
  value: string;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = items[value];
  return (
    <div className="hgrp-field-row reaction-picker-row">
      <span className="hgrp-field-label">{label}</span>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger>
          <button type="button" className="hgrp-clip-trigger reaction-picker-trigger">
            <span className="hgrp-clip-trigger-name">
              {current?.label ?? value}
              <span className="reaction-item-note"> {current?.description}</span>
            </span>
          </button>
        </Popover.Trigger>
        <Popover.Content className="hgrp-cmdk-popover" side="left" align="start" sideOffset={10}>
          <Command loop>
            <div className="hgrp-cmdk-input-wrap">
              <Search size={14} />
              <Command.Input className="hgrp-cmdk-input" placeholder={`选择${label}…`} />
            </div>
            <Command.List className="hgrp-cmdk-list">
              <Command.Empty className="hgrp-cmdk-empty">没有匹配项</Command.Empty>
              {Object.entries(items).map(([id, item]) => (
                <Command.Item
                  key={id}
                  value={`${id} ${item.label} ${item.description}`}
                  className={`hgrp-cmdk-item reaction-cmdk-item${id === value ? ' active' : ''}`}
                  onSelect={() => {
                    setOpen(false);
                    if (id !== value) onChange(id);
                  }}
                >
                  <span className="reaction-item-title">{item.label}</span>
                  <span className="reaction-item-note">{item.description}</span>
                </Command.Item>
              ))}
            </Command.List>
          </Command>
        </Popover.Content>
      </Popover.Root>
    </div>
  );
}
