import type { Point, Vec3 } from '../vec';
import * as box from './box';
import type { Box } from './box';
import * as capsule from './capsule';
import * as compound from './compound';
import type { Compound } from './compound';
import type { Capsule } from './capsule';
import * as cylinder from './cylinder';
import type { Cylinder } from './cylinder';
import * as sphere from './sphere';
import type { Sphere } from './sphere';

/** A region of space something acts on. Lengths in whatever unit its points are in. */
export type Shape = Sphere | Cylinder | Capsule | Box | Compound;

export function contains(shape: Shape, p: Point): boolean {
  switch (shape.kind) {
    case 'sphere':
      return sphere.contains(shape, p);
    case 'cylinder':
      return cylinder.contains(shape, p);
    case 'capsule':
      return capsule.contains(shape, p);
    case 'box':
      return box.contains(shape, p);
    case 'compound':
      return compound.contains(shape, p);
  }
}

/** The axis-aligned box the shape lies in: its low and high corners. */
export function bounds(shape: Shape): [Vec3, Vec3] {
  switch (shape.kind) {
    case 'sphere':
      return sphere.bounds(shape);
    case 'cylinder':
      return cylinder.bounds(shape);
    case 'capsule':
      return capsule.bounds(shape);
    case 'box':
      return box.bounds(shape);
    case 'compound':
      return compound.bounds(shape);
  }
}

/** The shape's volume. */
export function measure(shape: Shape): number {
  switch (shape.kind) {
    case 'sphere':
      return sphere.measure(shape);
    case 'cylinder':
      return cylinder.measure(shape);
    case 'capsule':
      return capsule.measure(shape);
    case 'box':
      return box.measure(shape);
    case 'compound':
      return compound.measure(shape);
  }
}

/** Its least extent across: what a sampling of it must resolve. */
export function thinnest(shape: Shape): number {
  switch (shape.kind) {
    case 'sphere':
      return sphere.thinnest(shape);
    case 'cylinder':
      return cylinder.thinnest(shape);
    case 'capsule':
      return capsule.thinnest(shape);
    case 'box':
      return box.thinnest(shape);
    case 'compound':
      return compound.thinnest(shape);
  }
}

/**
 * The shape in another frame of the same orientation: a point p becomes (p − `origin`) / `unit`
 * (world units to metres about an origin, say).
 */
export function rescale(shape: Shape, origin: Point, unit: number): Shape {
  const at = (p: Point): Vec3 => [
    (p[0] - origin[0]) / unit,
    (p[1] - origin[1]) / unit,
    (p[2] - origin[2]) / unit,
  ];
  switch (shape.kind) {
    case 'sphere':
      return { kind: 'sphere', center: at(shape.center), radius: shape.radius / unit };
    case 'cylinder':
      return {
        kind: 'cylinder',
        base: at(shape.base),
        radius: shape.radius / unit,
        height: shape.height / unit,
      };
    case 'capsule':
      return {
        kind: 'capsule',
        from: at(shape.from),
        to: at(shape.to),
        radius: shape.radius / unit,
      };
    case 'box':
      return {
        kind: 'box',
        center: at(shape.center),
        size: [shape.size[0] / unit, shape.size[1] / unit, shape.size[2] / unit],
      };
    case 'compound':
      return compound.rescale(shape, origin, unit);
  }
}

/** The shape moved by `offset`. */
export function translate(shape: Shape, offset: Point): Shape {
  return rescale(shape, [-offset[0], -offset[1], -offset[2]], 1);
}

/**
 * The shape grown by `by` on every side, the same kind of shape: a ball `by` across reaches into
 * the shape where its center lies in this one (but for a box's corners and a cylinder's rims,
 * which it rounds off less than they reach).
 */
export function inflate(shape: Shape, by: number): Shape {
  switch (shape.kind) {
    case 'sphere':
      return { ...shape, radius: shape.radius + by };
    case 'cylinder':
      return {
        kind: 'cylinder',
        base: [shape.base[0], shape.base[1] - by, shape.base[2]],
        radius: shape.radius + by,
        height: shape.height + 2 * by,
      };
    case 'capsule':
      return { ...shape, radius: shape.radius + by };
    case 'box':
      return {
        kind: 'box',
        center: shape.center,
        size: [shape.size[0] + 2 * by, shape.size[1] + 2 * by, shape.size[2] + 2 * by],
      };
    case 'compound':
      return compound.inflate(shape, by);
  }
}
