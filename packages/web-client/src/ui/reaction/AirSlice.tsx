import type { Air } from '@reaction/air/air';
import type { Box } from '@reaction/core/geometry';
import { memo, useEffect, useRef } from 'react';
import { useStore } from 'zustand';
import type { ReactionControls } from '../../stages/reactionScenario';

// ms between redraws; the GPU's air reaches its CPU mirror a few frames late anyway
const REDRAW_MS = 250;
const CELL_PX = 26;
// K: the narrowest span the colors stretch over, so still air is not painted as a gradient
const LEAST_SPAN = 2;

/**
 * The air cells in the vertical plane through the specimen: each cell's temperature as a color,
 * the flow through it as an arrow, the specimen's box outlined. Shown while the air has a place.
 */
export const AirSlice = memo(function AirSlice({ controls }: { controls: ReactionControls }) {
  const shown = useStore(controls.store, (s) => s.settings.placedAir && !s.settings.closed);
  const canvas = useRef<HTMLCanvasElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!shown) return;
    const draw = () => {
      const placed = controls.placedAir();
      if (!placed || !canvas.current) return;
      const text = drawSlice(canvas.current, placed.air, placed.subject);
      if (label.current) label.current.textContent = text;
    };
    draw();
    const timer = setInterval(draw, REDRAW_MS);
    return () => clearInterval(timer);
  }, [controls, shown]);
  if (!shown) return null;
  return (
    <div className="reaction-trace">
      <div className="reaction-trace-head">
        <span>空气切片（过样品的竖直面）</span>
        <span ref={label} className="reaction-trace-value" />
      </div>
      <canvas ref={canvas} className="reaction-slice" />
    </div>
  );
});

// Draws the slice and returns its legend: the temperature range and the fastest rise
function drawSlice(canvas: HTMLCanvasElement, air: Air, subject: Box): string {
  const { nx, ny, cellSize, origin } = air;
  const width = nx * CELL_PX;
  const height = ny * CELL_PX;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const z = Math.min(
    air.nz - 1,
    Math.max(0, Math.floor((subject.center[2] - origin[2]) / cellSize)),
  );
  let low = Infinity;
  let high = -Infinity;
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const t = air.temperature[x + nx * (y + ny * z)];
      low = Math.min(low, t);
      high = Math.max(high, t);
    }
  }
  if (high - low < LEAST_SPAN) {
    const middle = (high + low) / 2;
    low = middle - LEAST_SPAN / 2;
    high = middle + LEAST_SPAN / 2;
  }
  const flow: [number, number][] = [];
  let fastest = 0;
  let rising = 0;
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const c = x + nx * (y + ny * z);
      ctx.fillStyle = heat((air.temperature[c] - low) / (high - low));
      // y points up; the canvas's rows go down
      ctx.fillRect(x * CELL_PX, (ny - 1 - y) * CELL_PX, CELL_PX, CELL_PX);
      const u = 0.5 * (air.u[x + (nx + 1) * (y + ny * z)] + air.u[x + 1 + (nx + 1) * (y + ny * z)]);
      const v = 0.5 * (air.v[x + nx * (y + (ny + 1) * z)] + air.v[x + nx * (y + 1 + (ny + 1) * z)]);
      flow.push([u, v]);
      fastest = Math.max(fastest, Math.hypot(u, v));
      rising = Math.max(rising, v);
    }
  }
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.lineWidth = 1.5;
  if (fastest > 1e-4) {
    for (let i = 0; i < flow.length; i++) {
      const [u, v] = flow[i];
      const length = (Math.hypot(u, v) / fastest) * CELL_PX * 0.45;
      if (length < 1.5) continue;
      const angle = Math.atan2(-v, u);
      const cx = ((i % nx) + 0.5) * CELL_PX;
      const cy = (ny - 1 - Math.floor(i / nx) + 0.5) * CELL_PX;
      const tx = cx + Math.cos(angle) * length;
      const ty = cy + Math.sin(angle) * length;
      ctx.beginPath();
      ctx.moveTo(cx - Math.cos(angle) * length, cy - Math.sin(angle) * length);
      ctx.lineTo(tx, ty);
      ctx.lineTo(tx - Math.cos(angle - 0.5) * 4, ty - Math.sin(angle - 0.5) * 4);
      ctx.moveTo(tx, ty);
      ctx.lineTo(tx - Math.cos(angle + 0.5) * 4, ty - Math.sin(angle + 0.5) * 4);
      ctx.stroke();
    }
  }
  const scale = CELL_PX / cellSize;
  ctx.strokeStyle = '#f2c21b';
  ctx.lineWidth = 2;
  ctx.strokeRect(
    (subject.center[0] - subject.size[0] / 2 - origin[0]) * scale,
    height - (subject.center[1] + subject.size[1] / 2 - origin[1]) * scale,
    subject.size[0] * scale,
    subject.size[1] * scale,
  );
  const c = (k: number) => (k - 273.15).toFixed(1);
  return `${c(low)}–${c(high)} °C · 上升最快 ${(rising * 100).toFixed(1)} cm/s`;
}

// Cold blue through white to hot red, s in [0, 1]
function heat(s: number): string {
  const t = Math.min(1, Math.max(0, s));
  const r = t < 0.5 ? 40 + 400 * t : 240;
  const g = t < 0.5 ? 90 + 300 * t : 240 - 380 * (t - 0.5);
  const b = t < 0.5 ? 220 : 240 - 400 * (t - 0.5);
  return `rgb(${r | 0}, ${g | 0}, ${b | 0})`;
}
