/**
 * Why the page has no working GPU device:
 * - `unsupported`: the browser has no WebGPU at all
 * - `noAdapter`: it has, and offers no GPU (acceleration off, a blocked driver, a GPU process
 *   that crashed or that a browser update left behind)
 * - `noDevice`: it offers a GPU and does not open a device on it
 * - `deviceLost`: the device worked and is gone, and everything created on it with it
 */
export type GPUFailureReason = 'unsupported' | 'noAdapter' | 'noDevice' | 'deviceLost';

export class GPUFailure extends Error {
  constructor(
    readonly reason: GPUFailureReason,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'GPUFailure';
  }
}
