// A standing person's drag coefficient, about one
export const UPRIGHT_DRAG = 1;

/** C_d·A, m², of a body standing `height` m tall and `width` m across the flow. */
export function uprightDragArea(width: number, height: number): number {
  return UPRIGHT_DRAG * width * height;
}
