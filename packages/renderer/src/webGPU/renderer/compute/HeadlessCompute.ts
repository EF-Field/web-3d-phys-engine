import { globalContainer, type Token } from '../../core/decorators/DIContainer';
import { ServiceTokens } from '../../core/decorators';
import { initializeRendererServices, provideRendererServices } from '../../core/services';
import type { WebGPUContextOptions } from '../../core/types';
import { WebGPUContext } from '../../core/WebGPUContext';
import { ComputePass } from './ComputePass';
import type { ComputeFrame, ComputeStage } from './ComputeStage';

/**
 * The renderer's compute stages with no canvas and no frame loop: the device, the services and
 * the ComputePass the renderer runs, set up the way the renderer sets them up, each frame its
 * own submission. For compute whose result the CPU reads back (kernel tests).
 *
 * The services live in the renderer's one container, so a page holds one of these, as it holds
 * one renderer.
 */
export class HeadlessCompute {
  private frameCount = 0;

  private constructor(
    readonly device: GPUDevice,
    private readonly pass: ComputePass,
  ) {}

  static async create(
    stages: () => readonly ComputeStage[],
    options: WebGPUContextOptions = {},
  ): Promise<HeadlessCompute> {
    const context = new WebGPUContext();
    await context.initialize(undefined, options);
    provideRendererServices(context.getDevice(), context);
    await initializeRendererServices();
    return new HeadlessCompute(context.getDevice(), new ComputePass(stages()));
  }

  /** A renderer service, as the stages see it. */
  service<T>(token: Token<T>): T {
    return globalContainer.resolve(token);
  }

  /** One frame of the stages' work, run to completion. */
  async run(
    work: Partial<Pick<ComputeFrame, 'cloth' | 'factories' | 'fields' | 'instances' | 'cullViews'>>,
  ): Promise<void> {
    const frame: ComputeFrame = {
      cloth: work.cloth ?? [],
      factories: work.factories ?? [],
      fields: work.fields ?? [],
      instances: work.instances ?? [],
      cullViews: work.cullViews ?? [],
      globalUniforms: {
        time: 0,
        deltaTime: 0,
        frameCount: ++this.frameCount,
        screenSize: [0, 0],
        pixelRatio: 1,
      },
    };
    await this.pass.preload(frame);
    this.pass.prepare(frame);
    const encoder = this.device.createCommandEncoder({ label: 'headless_compute' });
    this.pass.encode(encoder);
    this.device.queue.submit([encoder.finish()]);
    await this.device.queue.onSubmittedWorkDone();
  }

  read(buffer: GPUBuffer): Promise<ArrayBuffer> {
    return this.service(ServiceTokens.BUFFER_MANAGER).readBuffer(buffer);
  }
}
