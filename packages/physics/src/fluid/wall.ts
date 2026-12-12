/**
 * The drag rate (per metre, as dragRate's) a wall puts on the fluid in a layer `height` m
 * thick over it: the wall shear ½·C_f·ρ·|u|·u spread over the layer's mass, skin friction
 * coefficient `friction` (0.003 a smooth floor, 0.01 rough ground). dragKept with it and the
 * flow's speed along the wall gives what the layer keeps over a step.
 */
export function wallDragRate(friction: number, height: number): number {
  return (0.5 * friction) / height;
}
