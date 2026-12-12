// A smooth sphere's drag coefficient below the drag crisis
export const SPHERE_DRAG = 0.47;

/** C_d·A, m², of a ball of `radius` m: its cross-section π·r². */
export function sphereDragArea(radius: number, coefficient = SPHERE_DRAG): number {
  return coefficient * Math.PI * radius * radius;
}
