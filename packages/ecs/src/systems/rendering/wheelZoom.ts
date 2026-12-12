/**
 * The factor a wheel step multiplies a camera's distance by: wheel forward (negative deltaY)
 * brings the camera closer, wheel back moves it away. Every camera mode zooms through this, so
 * the wheel means the same thing in all of them.
 */
export function wheelZoomFactor(deltaY: number, sensitivity: number): number {
  return Math.exp(deltaY * sensitivity);
}
