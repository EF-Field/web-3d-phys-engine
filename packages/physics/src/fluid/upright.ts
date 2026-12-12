// A standing person's drag coefficient, about one
export const DRAG = 1;

/** C_d·A, m², of a body standing `height` m tall and `width` m across the flow. */
export function dragArea(width: number, height: number): number {
  return DRAG * width * height;
}
