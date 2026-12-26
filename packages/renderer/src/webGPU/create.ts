import type { GPUFailure } from './core/GPUFailure';
import type { RendererExtensions } from './core/materialFamily';
import { WebGPURenderer } from './renderer/WebGPURenderer';

export function createWebGPURenderer(
  rootElement: HTMLElement,
  name: string,
  canvas: HTMLCanvasElement,
  extensions: RendererExtensions = {},
  onDeviceLost?: (failure: GPUFailure) => void,
): Promise<WebGPURenderer> {
  return WebGPURenderer.create(rootElement, name, canvas, extensions, onDeviceLost);
}
