import type { InstanceBatch } from '@renderer/frame/types';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import { Component } from '../../core/ecs/Component';
import type { IEntity } from '../../core/ecs/types';

export interface InstanceRenderProps {
  batches?: InstanceBatch[];
  assets?: readonly string[];
}

/**
 * The instance batches one entity draws: the seam between whatever lays out many copies of a
 * mesh (the factory, a forest) and WebGPURenderSystem, which gathers every shown entity's
 * batches into FrameData.instances. The producer owns the arrays and rewrites them when what
 * they show changes; the renderer uploads them every frame they are drawn.
 */
export class InstanceRenderComponent extends Component {
  static componentName = 'InstanceRender';

  batches: InstanceBatch[] = [];
  visible = true;
  // The registered assets the batches draw from, kept loaded while the component is attached.
  // A producer that manages its assets' lifetime itself (the factory) leaves this empty.
  assets: readonly string[] = [];
  private using: readonly string[] = [];

  constructor(props?: InstanceRenderProps) {
    super(InstanceRenderComponent.componentName);
    this.batches = props?.batches ?? [];
    this.assets = props?.assets ?? [];
  }

  recreate(props?: InstanceRenderProps): void {
    this.reset();
    this.batches = props?.batches ?? [];
    this.assets = props?.assets ?? [];
  }

  onAttach(entity: IEntity): void {
    super.onAttach(entity);
    for (const asset of this.assets) assetRegistry.acquire(asset);
    this.using = this.assets;
  }

  onDetach(): void {
    for (const asset of this.using) assetRegistry.release(asset);
    this.using = [];
    super.onDetach();
  }

  reset(): void {
    super.reset();
    this.visible = true;
    this.batches = [];
    this.assets = [];
  }
}
