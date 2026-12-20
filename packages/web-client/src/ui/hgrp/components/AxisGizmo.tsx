import { type PointerEvent as ReactPointerEvent, type ReactNode, useRef } from 'react';
import type { ViewBasis } from '../../workbench/world';

export type Vec3 = [number, number, number];

export interface GizmoAxis {
  id: '+x' | '-x' | '+y' | '-y' | '+z' | '-z';
  direction: Vec3;
}

export const GIZMO_AXES: readonly GizmoAxis[] = [
  { id: '+x', direction: [1, 0, 0] },
  { id: '-x', direction: [-1, 0, 0] },
  { id: '+y', direction: [0, 1, 0] },
  { id: '-y', direction: [0, -1, 0] },
  { id: '+z', direction: [0, 0, 1] },
  { id: '-z', direction: [0, 0, -1] },
];

const AXIS_COLORS = { x: '#ff3653', y: '#8adb00', z: '#2c8fff' } as const;

// Pointer travel, in px, past which a press is a drag rather than a click on an axis
const DRAG_THRESHOLD = 3;

export const dot = (a: Vec3, b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export const cross = (a: readonly number[], b: readonly number[]): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** A world direction as the gizmo draws it: screen offset from the centre (y down) and depth
 * toward the viewer, all in units of the gizmo's radius. */
export function projectDirection(basis: ViewBasis, direction: Vec3) {
  return {
    x: dot(direction, basis.right),
    y: -dot(direction, basis.up),
    depth: dot(direction, cross(basis.right, basis.up)),
  };
}

interface AxisGizmoProps {
  basis: ViewBasis;
  size: number;
  // A click on an axis bubble
  onAxis?: (axis: GizmoAxis) => void;
  // A drag across the gizmo, by this many px since the last move (y down)
  onDrag?: (dx: number, dy: number) => void;
  // Drawn over the axes, in the gizmo's frame: origin at the centre, the axis length as unit
  children?: (radius: number) => ReactNode;
  title?: string;
}

/**
 * The world axes as the view sees them: a bubble at the end of each, labelled on the positive
 * ones, the nearer ones drawn over the farther. Clicking a bubble and dragging the gizmo are
 * the owner's to interpret.
 */
export function AxisGizmo({ basis, size, onAxis, onDrag, children, title }: AxisGizmoProps) {
  const press = useRef<{ x: number; y: number; dragging: boolean } | undefined>(undefined);
  const half = size / 2;
  const bubble = size * 0.1;
  const radius = half - bubble - 2;

  const axes = GIZMO_AXES.map((axis) => ({
    axis,
    ...projectDirection(basis, axis.direction),
  })).sort((a, b) => a.depth - b.depth);

  const down = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    press.current = { x: event.clientX, y: event.clientY, dragging: false };
  };
  const move = (event: ReactPointerEvent<SVGSVGElement>) => {
    const state = press.current;
    if (!state) return;
    const dx = event.clientX - state.x;
    const dy = event.clientY - state.y;
    if (!state.dragging && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    state.dragging = true;
    state.x = event.clientX;
    state.y = event.clientY;
    onDrag?.(dx, dy);
  };
  const up = (event: ReactPointerEvent<SVGSVGElement>) => {
    const state = press.current;
    press.current = undefined;
    if (!state || state.dragging || !onAxis) return;
    const box = event.currentTarget.getBoundingClientRect();
    const px = event.clientX - box.left - half;
    const py = event.clientY - box.top - half;
    // The nearest bubble under the pointer: the last drawn wins
    const hit = [...axes]
      .reverse()
      .find((entry) => Math.hypot(entry.x * radius - px, entry.y * radius - py) <= bubble + 2);
    if (hit) onAxis(hit.axis);
  };

  return (
    <svg
      className="hgrp-axis-gizmo"
      width={size}
      height={size}
      viewBox={`${-half} ${-half} ${size} ${size}`}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => (press.current = undefined)}
    >
      {title && <title>{title}</title>}
      <circle className="hgrp-axis-gizmo-backdrop" r={half - 1} />
      {axes.map(({ axis, x, y, depth }) => {
        const color = AXIS_COLORS[axis.id[1] as 'x' | 'y' | 'z'];
        const positive = axis.id[0] === '+';
        const cx = x * radius;
        const cy = y * radius;
        // Far bubbles fade a little, so the depth order reads at a glance
        const opacity = 0.75 + 0.25 * Math.max(depth, 0);
        return (
          <g key={axis.id} opacity={opacity}>
            {positive && <line x1={0} y1={0} x2={cx} y2={cy} stroke={color} strokeWidth={2} />}
            <circle
              cx={cx}
              cy={cy}
              r={positive ? bubble : bubble * 0.8}
              fill={positive ? color : `${color}55`}
              stroke={color}
              strokeWidth={positive ? 0 : 1.5}
            />
            {positive && (
              <text
                x={cx}
                y={cy}
                className="hgrp-axis-gizmo-label"
                fontSize={bubble * 1.15}
                textAnchor="middle"
                dominantBaseline="central"
              >
                {axis.id[1].toUpperCase()}
              </text>
            )}
          </g>
        );
      })}
      {children?.(radius)}
    </svg>
  );
}
