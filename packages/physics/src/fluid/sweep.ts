/**
 * N·s a body moving at `speed` (m/s) gives the fluid of `density` it sweeps out of `volume` m³:
 * the swept fluid's mass times the speed, times `share`, how much of its own speed the body
 * leaves the fluid with (C_d / 2 of the drag law for the face it sweeps with).
 */
export function sweptMomentum(
  density: number,
  volume: number,
  speed: number,
  share: number,
): number {
  return density * volume * speed * share;
}
