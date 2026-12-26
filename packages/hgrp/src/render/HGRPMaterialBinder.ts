import {
  HGRP_DEFAULT_SAMPLER_STATE,
  HGRP_MATERIAL_PARAMS_LAYOUT,
  HGRP_SAMPLER_BINDINGS,
  HGRPMaterialDescriptor,
  type HGRPParamsLayout,
  hgrpParamsLayoutForVariant,
  hgrpPermutationEnables,
  hgrpShadowCutout,
  hgrpSlotSrgb,
  hgrpTextureBindings,
  HGRPUnsetTexture,
  packHGRPParams,
} from './material';
import { BindGroupManager } from '@renderer/webGPU/core/BindGroupManager';
import { BufferManager } from '@renderer/webGPU/core/BufferManager';
import { Inject, ServiceTokens } from '@renderer/webGPU/core/decorators';
import { dataKey } from '@renderer/webGPU/core/drawOwnership';
import {
  getOrCreateHGRPDissolveClipBindGroupLayout,
  getOrCreateHGRPOutlineDissolveBindGroupLayout,
} from './HGRPDissolveResources';
import {
  getOrCreateHGRPMaterialBindGroupLayout,
  getOrCreateHGRPOutlineBindGroupLayout,
} from './HGRPMaterialResources';
import type { MaterialBinder, MaterialSource } from '@renderer/webGPU/core/MaterialBinder';
import { scoped } from '@renderer/webGPU/core/resourceGraph';
import { TextureManager } from '@renderer/webGPU/core/TextureManager';
import { BufferType } from '@renderer/webGPU/core/types';
import type { FamilyDefaultTexel } from '@renderer/webGPU/core/materialFamily';
import { getOrCreateCharacterShadowCutoutBindGroupLayout } from '@renderer/webGPU/core/shadingResources';

// Unity's built-in "bump" (0.5, 0.5, 1, 0.5): the Properties default of an HGRP data slot
// whose alpha is part of the formula (the fur direction map's strand length). The renderer
// creates it from the family's defaultTextures.
export const HGRP_DEFAULT_TEXTURES: Readonly<Record<string, FamilyDefaultTexel>> = {
  hgrp_default_bump: [128, 128, 255, 128],
};

// The default textures that stand in for an empty HGRP slot: the renderer's own
// (WebGPURenderer.createDefaultGLTFTextures) and the family's; a slot without `unset` falls back
// to white.
const HGRP_UNSET_TEXTURE_IDS: Readonly<Record<HGRPUnsetTexture, string>> = {
  white: 'gltf_default_white',
  black: 'gltf_default_black',
  bump: 'hgrp_default_bump',
};

/**
 * The bind groups of the HGRP materials: the material group (group 2) of their own pipelines,
 * and the groups the outline hull, the depth-only dissolve clip and the shadow cutout read.
 * Everything it creates lives in the renderer's managers under the material's key, so instances
 * share it; it holds nothing but a packing scratch.
 */
export class HGRPMaterialBinder {
  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.BUFFER_MANAGER) private accessor bufferManager!: BufferManager;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  @Inject(ServiceTokens.TEXTURE_MANAGER) private accessor textureManager!: TextureManager;
  @Inject(ServiceTokens.MATERIAL_BINDER) private accessor materialBinder!: MaterialBinder;

  // Every material's params are packed here in turn; writeBuffer copies them out at once
  private paramsScratch = new Float32Array(0);

  /**
   * Get or create the HGRP material bind group (group 2) and write its preset-driven params.
   * Entries, uniform size and packing all derive from the material contract (render/material —
   * the same source the pipeline layout and the generated WGSL come from). The bind group
   * holds the slots of the material's permutation, so its cache id carries the permutation's
   * shader id: the calibration GUI can re-resolve a material to another permutation at run
   * time, and the old bind group's layout would then no longer match the pipeline. The
   * uniform buffer stays keyed by materialKey alone — the struct is shared by every
   * permutation, and the outline pass reads the same buffer. Texture slots resolve through
   * the same registry chain as glTF textures; ramps/LUTs bind a clamp sampler because they
   * are lookup strips, not tiling images. The white fallback only ever fills an ungated slot
   * (_BaseMap on the default-fill materials, the VFX layers): an enabled subsystem has every
   * texture it samples by construction (hgrpResolvePermutation).
   */
  ensureMaterialBindGroup(renderable: MaterialSource): GPUBindGroup {
    const material = renderable.material as HGRPMaterialDescriptor;
    const layout = getOrCreateHGRPMaterialBindGroupLayout(
      this.bindGroupManager,
      material.permutation,
    );
    const materialId = dataKey(renderable, renderable.materialKey);
    const bindGroupId = scoped(materialId, `bind@${material.customShaderId}`);

    const paramsLayout = hgrpParamsLayoutForVariant(material.variant);
    const materialBuffer = this.bufferManager.createCustomBuffer(scoped(materialId, 'params'), {
      type: BufferType.UNIFORM,
      size: paramsLayout.byteSize,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const bindGroup = this.bindGroupManager.ensureBindGroup(bindGroupId, () => {
      const textureEntries: GPUBindGroupEntry[] = hgrpTextureBindings(material.permutation).flatMap(
        ({ binding, slot, unset, sampler }): GPUBindGroupEntry[] => {
          const texture = this.materialBinder.resolveTexture(
            material.textures[slot],
            HGRP_UNSET_TEXTURE_IDS[unset ?? 'white'],
            hgrpSlotSrgb(material, slot),
          );
          const view = { binding, resource: this.textureManager.viewOf(texture) };
          if (!sampler) return [view];
          const state = material.samplers[slot] ?? HGRP_DEFAULT_SAMPLER_STATE;
          return [
            view,
            { binding: sampler.binding, resource: this.textureManager.getUnitySampler(state) },
          ];
        },
      );
      return {
        layout,
        entries: [
          { binding: 0, resource: { buffer: materialBuffer } },
          ...textureEntries,
          {
            binding: HGRP_SAMPLER_BINDINGS.base,
            resource: this.textureManager.getSampler('linear'),
          },
          {
            binding: HGRP_SAMPLER_BINDINGS.ramp,
            resource: this.textureManager.getSampler('clamp'),
          },
        ],
        label: bindGroupId.id,
      };
    });

    this.writeParams(materialBuffer, paramsLayout, material);

    return bindGroup;
  }

  private writeParams(
    buffer: GPUBuffer,
    layout: HGRPParamsLayout,
    material: HGRPMaterialDescriptor,
  ): void {
    const floats = layout.byteSize / 4;
    if (this.paramsScratch.length < floats) this.paramsScratch = new Float32Array(floats);
    packHGRPParams(layout, material, this.paramsScratch);
    this.device.queue.writeBuffer(buffer, 0, this.paramsScratch, 0, floats);
  }

  /**
   * Get or create the outline bind group (group 2 of the outline pipeline) for an HGRP
   * material: the same uniform buffer as the variant bind group (created above, cached by
   * label) plus the base map that drives the outline color. A dissolving material's hull also
   * binds the dissolve noise (HGRPDissolveResources.ts).
   */
  ensureOutlineBindGroup(renderable: MaterialSource): GPUBindGroup {
    const material = renderable.material as HGRPMaterialDescriptor;
    const dissolve = hgrpPermutationEnables(material.permutation, 'characterDissolve');
    const layout = dissolve
      ? getOrCreateHGRPOutlineDissolveBindGroupLayout(this.bindGroupManager)
      : getOrCreateHGRPOutlineBindGroupLayout(this.bindGroupManager);
    const materialId = dataKey(renderable, renderable.materialKey);
    const bindGroupId = scoped(materialId, dissolve ? 'outline_dissolve' : 'outline');

    const materialBuffer = this.bufferManager.createCustomBuffer(scoped(materialId, 'params'), {
      type: BufferType.UNIFORM,
      size: HGRP_MATERIAL_PARAMS_LAYOUT.byteSize,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    return this.bindGroupManager.ensureBindGroup(bindGroupId, () => {
      const baseMap = this.materialBinder.resolveTexture(
        material.textures._BaseMap,
        'gltf_default_white',
        hgrpSlotSrgb(material, '_BaseMap'),
      );
      // Width mask (ST): white = full stroke, so the default-white fallback is a no-op. A
      // material can hold a mask it has switched off (another character's, left in the slot)
      const outlineMask = this.materialBinder.resolveTexture(
        material.floats._EnableOutlineMask === 1 ? material.textures._OutlineMask : undefined,
        'gltf_default_white',
      );

      const entries: GPUBindGroupEntry[] = [
        { binding: 0, resource: { buffer: materialBuffer } },
        { binding: 1, resource: this.textureManager.viewOf(baseMap) },
        { binding: 2, resource: this.textureManager.getSampler('linear') },
        { binding: 3, resource: this.textureManager.viewOf(outlineMask) },
      ];
      if (dissolve) {
        entries.push({
          binding: 4,
          resource: this.textureManager.viewOf(this.resolveDissolveTexture(material)),
        });
      }
      return { layout, entries, label: bindGroupId.id };
    });
  }

  /**
   * Get or create the dissolve clip bind group (group 3 of the depth prepass's and the shadow
   * caster's dissolve pipelines) of a material whose permutation carries the character
   * dissolve: its uniform buffer and dissolve noise. Those passes run before the color pass
   * writes the frame's uniform, so the uniform is packed and written here too — a dissolve's
   * params change every frame, and a stale buffer would cut the shadow a frame behind.
   */
  ensureDissolveClipBindGroup(renderable: MaterialSource): GPUBindGroup {
    const material = renderable.material as HGRPMaterialDescriptor;
    const materialId = dataKey(renderable, renderable.materialKey);
    const materialBuffer = this.bufferManager.createCustomBuffer(scoped(materialId, 'params'), {
      type: BufferType.UNIFORM,
      size: HGRP_MATERIAL_PARAMS_LAYOUT.byteSize,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const bindGroupId = scoped(materialId, 'dissolve_clip');
    const bindGroup = this.bindGroupManager.ensureBindGroup(bindGroupId, () => ({
      layout: getOrCreateHGRPDissolveClipBindGroupLayout(this.bindGroupManager),
      entries: [
        { binding: 0, resource: { buffer: materialBuffer } },
        {
          binding: 1,
          resource: this.textureManager.viewOf(this.resolveDissolveTexture(material)),
        },
        { binding: 2, resource: this.textureManager.getSampler('linear') },
      ],
      label: bindGroupId.id,
    }));
    this.writeParams(materialBuffer, HGRP_MATERIAL_PARAMS_LAYOUT, material);
    return bindGroup;
  }

  private resolveDissolveTexture(material: HGRPMaterialDescriptor): GPUTexture {
    const slot = hgrpTextureBindings(material.permutation).find(
      (binding) => binding.slot === '_DissolveTex',
    );
    if (!slot) {
      throw new Error(`HGRP ${material.materialName}: no dissolve slot in its permutation`);
    }
    return this.materialBinder.resolveTexture(
      material.textures[slot.slot],
      HGRP_UNSET_TEXTURE_IDS[slot.unset ?? 'white'],
      hgrpSlotSrgb(material, slot.slot),
    );
  }

  /**
   * Get or create the cutout bind group (group 2 of the character shadow pass's cutout
   * pipeline) for an alpha-tested HGRP material, and write its uniform — every frame, so a
   * threshold dialled in the calibration GUI reaches the shadow on the next frame as it reaches
   * the surface. The cache id carries the cutout slot, which a permutation change can switch.
   */
  ensureShadowCutoutBindGroup(renderable: MaterialSource): GPUBindGroup {
    const material = renderable.material as HGRPMaterialDescriptor;
    const cutout = hgrpShadowCutout(material);
    const materialId = dataKey(renderable, renderable.materialKey);
    const buffer = this.bufferManager.createCustomBuffer(scoped(materialId, 'shadow_cutout'), {
      type: BufferType.UNIFORM,
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const bindGroupId = scoped(materialId, `shadow_cutout@${cutout.slot}`);
    const bindGroup = this.bindGroupManager.ensureBindGroup(bindGroupId, () => {
      const texture = this.materialBinder.resolveTexture(
        material.textures[cutout.slot],
        'gltf_default_white',
        cutout.srgb,
      );
      return {
        layout: getOrCreateCharacterShadowCutoutBindGroupLayout(this.bindGroupManager),
        entries: [
          { binding: 0, resource: { buffer } },
          { binding: 1, resource: this.textureManager.viewOf(texture) },
          { binding: 2, resource: this.textureManager.getSampler('linear') },
        ],
        label: bindGroupId.id,
      };
    });
    this.device.queue.writeBuffer(
      buffer,
      0,
      new Float32Array([
        ...cutout.st,
        cutout.threshold,
        cutout.baseAlpha,
        cutout.uvSet,
        cutout.mipBias,
      ]),
    );
    return bindGroup;
  }
}
