// A compact bluff body's drag coefficient: a cube's
export const DRAG = 1.05;

/**
 * C_d·A, m², of a box of half extents (m) in a flow from any side: its mean cross-section,
 * a quarter of a convex body's surface.
 */
export function dragArea(halfX: number, halfY: number, halfZ: number): number {
  return DRAG * 2 * (halfX * halfY + halfY * halfZ + halfX * halfZ);
}
