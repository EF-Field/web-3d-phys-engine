// Completed WebGPURenderer.render() calls: frames submitted, not started (a tick that finds a
// frame in flight starts none).
let presented = 0;
const waiters: { target: number; resolve: () => void }[] = [];

export function framesPresented(): number {
  return presented;
}

export function afterPresentedFrames(count: number): Promise<void> {
  if (count <= 0) return Promise.resolve();
  return new Promise((resolve) => waiters.push({ target: presented + count, resolve }));
}

export function notifyFramePresented(): void {
  presented++;
  for (let i = waiters.length - 1; i >= 0; i--) {
    if (waiters[i].target <= presented) {
      // The canvas shows a frame only once the task that submitted it has ended; read back
      // inside that task, it is not the picture on the page yet
      setTimeout(waiters[i].resolve);
      waiters.splice(i, 1);
    }
  }
}
