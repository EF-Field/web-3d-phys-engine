import { FrameData, RenderData } from '@renderer/frame/types';
import { preparedBindGroup } from '../frame/DrawListBuilder';
import { growByTransformedBox } from '../../../geometry/bounds';
import { mat4, vec3 } from 'gl-matrix';

import { BindGroupManager } from '../../core/BindGroupManager';
import { Inject, ServiceTokens } from '../../core/decorators';
import { GeometryManager } from '../../core/GeometryManager';
import type { FamilyDepthHooks, MaterialFamilies, MaterialFamily } from '../../core/materialFamily';
import { MVPUniformManager, mvpBindingKey } from '../../core/MVPUniformManager';
import { RenderPipelineCache, RenderPipelineRequest } from '../../core/pipeline/PipelineCache';
import { createGltfVertexBufferLayout } from '../../core/pipeline/vertexLayouts';
import gltfMorphingShader from '../../core/shaders/core/gltf_morphing.wgsl';
import gltfSkinningShader from '../../core/shaders/core/gltf_skinning.wgsl';
import characterShadowShader from '../../core/shaders/passes/character_shadow.wgsl';
import { BufferType } from '../../core/types';
import { BufferManager } from '../../core/BufferManager';
import { effectiveCharacterLightDirection, sceneSettings } from '../sceneSettings';
import { GPUPassTimer } from '../../core/GPUPassTimer';
import { persistent } from '../../core/resourceGraph';
import { drawGeometryId } from '../../core/drawOwnership';
import {
  DEPTH_CLIP_GROUP,
  getOrCreateCharacterShadowCutoutBindGroupLayout,
  getOrCreateEmptyBindGroup,
  getOrCreateEmptyBindGroupLayout,
} from '../../core/shadingResources';

// A renderable a material family casts into the map
/**
 * A character caster of a frame, with the bind groups its cutout and dissolve clip bind,
 * resolved by `prepare`: the frame's own, never a table on the pass.
 */
export interface CasterDraw {
  renderable: RenderData;
  family: MaterialFamily;
  depth: FamilyDepthHooks;
  cutout: boolean;
  clips: boolean;
  cutoutGroup?: GPUBindGroup;
  dissolveGroup?: GPUBindGroup;
}

/**
 * Character self-shadow pass
 *
 * Renders the HGRP characters depth-only from the key light into a square shadow map, which the
 * shading samples as its occlusion term. This is part of the shading model, not an addition: its
 * skin and cloth shading multiply the lighting ceiling by `_ScreenSpaceShadowMask.y`
 * (hgrp-shading-model §1.5 / §2), and with that term at 1 a character has no hair
 * shadow on the face and no sleeve shadow on the arm. The captured frame also has
 * `_CharacterParams1.z = 1`, which turns the DIRECTIONAL shadow off for characters — so a
 * character's shadows are its own, and this pass covers only the characters.
 *
 * The volume is the bounding sphere of the shadow-casting HGRP draws, so it is stable as they
 * move (a tight box fit swims). Bind-pose geometry bounds are what the frame carries, so a
 * posed limb can reach outside them; the sphere is padded for that.
 */
export interface CharacterShadowTargets {
  getShadowView(): GPUTextureView;
  getShadowMapSize(): number;
  getShadowFormat(): GPUTextureFormat;
}

// Pad on the geometry bounds, as a fraction of the radius: the bounds are the bind pose's, and
// an arm raised over the head reaches past them.
const POSE_PADDING = 1.25;

export class CharacterShadowPass {
  // One pipeline per (family, cutout, dissolve) combination a caster asks for
  private readonly pipelines = new RenderPipelineCache(() => this.device);
  // One module per family: each splices its own clip
  private readonly shaderModules = new Map<MaterialFamily, GPUShaderModule>();
  private cameraBindGroup?: GPUBindGroup;

  // The light's view-projection for this frame, which the shading needs to look the map up;
  // identity and `valid` false when nothing casts.
  readonly lightViewProj = mat4.create();
  private valid = false;
  // Half the volume's depth range in world units — the scale a world-space bias converts through
  private radius = 1;

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.GPU_PASS_TIMER) private accessor gpuPassTimer!: GPUPassTimer;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  @Inject(ServiceTokens.MVP_UNIFORM_MANAGER) private accessor mvpUniformManager!: MVPUniformManager;
  @Inject(ServiceTokens.GEOMETRY_MANAGER) private accessor geometryManager!: GeometryManager;
  @Inject(ServiceTokens.BUFFER_MANAGER) private accessor bufferManager!: BufferManager;
  @Inject(ServiceTokens.MATERIAL_FAMILIES) private accessor families!: MaterialFamilies;

  constructor(private readonly targets: CharacterShadowTargets) {}

  // (texel size in uv, unused, strength, valid) and (normal offset, offset toward the light,
  // 0, 0) in world units — the two rows the SceneLighting uniform carries for the shading's
  // lookup (lighting/character_shadow.wgsl scales both offsets by its slope term).
  shadowParams(): [number, number, number, number] {
    const size = this.targets.getShadowMapSize();
    return [1 / size, 0, sceneSettings.shadow.strength, this.valid ? 1 : 0];
  }

  lookupOffsets(): [number, number] {
    // The normal offset is one texel's world size times the knob, so it scales with how
    // coarse the map is here; the light offset converts the knob from the volume's normalized
    // depth (its full range is 2 x radius) to world units.
    const depthRange = 2 * this.radius;
    return [
      (sceneSettings.shadow.normalBias * depthRange) / this.targets.getShadowMapSize(),
      sceneSettings.shadow.depthBias * depthRange,
    ];
  }

  /**
   * What the pass needs to cast these renderables, built ahead of the frame that first draws
   * them: their geometry and bindings, and the pipelines compiled off the frame.
   */
  async preload(frameData: FrameData): Promise<void> {
    const compiling: Promise<unknown>[] = [];
    for (const { renderable, family, depth, cutout, clips } of this.casters(frameData)) {
      compiling.push(this.pipelines.compile(this.pipelineRequest(family, cutout, clips)));
      this.geometryManager.createGeometryFromData(drawGeometryId(renderable), {
        geometryData: renderable.geometryData,
      });
      if (cutout) await depth.bindShadowCutout(renderable);
      if (clips) await depth.bindClip(renderable);
    }
    await Promise.all(compiling);
  }

  /**
   * Fits the light volume to this frame's casters, writes the light camera and resolves the
   * casters' cutout and dissolve bindings, returning the frame's casters for `execute` and the
   * scene shadow (encodeCasters). Runs before the SceneLighting uniform is packed, because that
   * uniform carries the matrix the shading reads.
   */
  async prepare(frameData: FrameData): Promise<CasterDraw[]> {
    this.valid = false;
    const casters = this.casters(frameData);
    const cutouts = new Map<string, GPUBindGroup>();
    const dissolves = new Map<string, GPUBindGroup>();
    for (const draw of casters) {
      const { renderable, depth, cutout, clips } = draw;
      const key = renderable.materialKey;
      if (cutout) {
        draw.cutoutGroup = cutouts.get(key) ?? (await depth.bindShadowCutout(renderable));
        cutouts.set(key, draw.cutoutGroup);
      }
      if (clips) {
        draw.dissolveGroup = dissolves.get(key) ?? (await depth.bindClip(renderable));
        dissolves.set(key, draw.dissolveGroup);
      }
    }
    if (!sceneSettings.shadow.enabled || casters.length === 0) {
      return casters;
    }

    const min = vec3.fromValues(Infinity, Infinity, Infinity);
    const max = vec3.fromValues(-Infinity, -Infinity, -Infinity);
    for (const { renderable } of casters) {
      growByTransformedBox(min, max, renderable.worldMatrix, renderable.geometryData.bounds);
    }

    const center = vec3.create();
    vec3.add(center, min, max);
    vec3.scale(center, center, 0.5);
    const extent = vec3.create();
    vec3.sub(extent, max, min);
    this.radius = Math.max(vec3.length(extent) * 0.5 * POSE_PADDING, 1e-3);

    // Look at the volume from the light: when VFXPPCharacterDirectionalLight sets
    // selfShadowRealisticMode = true (charShadowMode = 0 SceneLight), project from the scene
    // directional light instead of the stylized virtual character key light.
    const cdl = frameData.scene.screenEffects?.characterDirectionalLight?.active
      ? frameData.scene.screenEffects.characterDirectionalLight
      : undefined;
    const cv = frameData.scene.screenEffects?.characterVolume?.active
      ? frameData.scene.screenEffects.characterVolume
      : undefined;
    const cdlWins = Boolean(cdl && (!cv || (cdl.priority ?? 0) >= (cv.priority ?? 0)));
    const rawDir =
      cdlWins && cdl?.selfShadowRealisticMode
        ? sceneSettings.lightDirection
        : effectiveCharacterLightDirection(frameData.scene.screenEffects, frameData.scene.camera);
    const direction = vec3.normalize(vec3.create(), rawDir);
    const eye = vec3.scaleAndAdd(vec3.create(), center, direction, this.radius);
    const up: vec3 = Math.abs(direction[1]) > 0.99 ? [0, 0, 1] : [0, 1, 0];
    const view = mat4.lookAt(mat4.create(), eye, center, up);
    // Zero-to-one depth, as WebGPU clips it; the shading's lookup assumes that range.
    const projection = mat4.orthoZO(
      mat4.create(),
      -this.radius,
      this.radius,
      -this.radius,
      this.radius,
      0,
      2 * this.radius,
    );
    mat4.multiply(this.lightViewProj, projection, view);
    this.valid = true;

    this.device.queue.writeBuffer(this.cameraBuffer(), 0, new Float32Array(this.lightViewProj));
    return casters;
  }

  execute(commandEncoder: GPUCommandEncoder, frameData: FrameData, casters: CasterDraw[]): void {
    if (!this.valid) {
      // Nothing to render AND nothing to hide: `prepare` left the parameters marked invalid, so
      // the shading returns 1 without sampling and a stale map cannot leak into the picture.
      // Skipping the pass keeps a stage with no characters from clearing the map every frame.
      return;
    }

    const renderPass = commandEncoder.beginRenderPass({
      label: 'character_shadow_pass',
      timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, 'characterShadow'),
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.targets.getShadowView(),
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });

    this.encodeCasters(renderPass, frameData, casters, this.ensureCameraBindGroup());
    renderPass.end();
  }

  /** A bind group of the casters' light camera (group 1) over a view-projection buffer. */
  createCameraBindGroup(label: string, buffer: GPUBuffer): GPUBindGroup {
    return this.device.createBindGroup({
      label,
      layout: this.cameraLayout(),
      entries: [{ binding: 0, resource: { buffer } }],
    });
  }

  /**
   * Draws this frame's character casters depth-only into an open pass, from the light camera
   * `camera` holds: this pass's own map, or the scene shadow's. `casters` are those `prepare`
   * returned for the frame.
   */
  encodeCasters(
    renderPass: GPURenderPassEncoder,
    frameData: FrameData,
    casters: CasterDraw[],
    camera: GPUBindGroup,
  ): void {
    if (casters.length === 0) return;
    renderPass.setBindGroup(1, camera);

    // Grouped by pipeline: solid, cutout, dissolving, dissolving cutout
    const rank = (draw: CasterDraw) => (draw.cutout ? 1 : 0) + (draw.clips ? 2 : 0);
    const ordered = [...casters].sort((a, b) => rank(a) - rank(b));
    let boundPipeline: GPURenderPipeline | undefined;
    let boundCutout: GPUBindGroup | undefined;
    let boundDissolve: GPUBindGroup | undefined;
    let boundGeometryId: string | undefined;
    let boundMvpKey: string | undefined;
    for (const draw of ordered) {
      const { renderable, family } = draw;
      const cutout = draw.cutout ? preparedBindGroup(draw.cutoutGroup, renderable) : undefined;
      const dissolve = draw.clips ? preparedBindGroup(draw.dissolveGroup, renderable) : undefined;
      const pipeline = this.pipelines.get(this.pipelineRequest(family, !!cutout, !!dissolve));
      if (pipeline !== boundPipeline) {
        renderPass.setPipeline(pipeline);
        boundPipeline = pipeline;
        // A dissolving solid caster's pipeline has no cutout group of its own
        if (dissolve && !cutout) {
          renderPass.setBindGroup(2, getOrCreateEmptyBindGroup(this.bindGroupManager));
          boundCutout = undefined;
        }
      }
      if (cutout && cutout !== boundCutout) {
        renderPass.setBindGroup(2, cutout);
        boundCutout = cutout;
      }
      if (dissolve && dissolve !== boundDissolve) {
        renderPass.setBindGroup(DEPTH_CLIP_GROUP, dissolve);
        boundDissolve = dissolve;
      }
      const geometry = this.geometryManager.createGeometryFromData(drawGeometryId(renderable), {
        geometryData: renderable.geometryData,
      });
      const mvpKey = mvpBindingKey(renderable, geometry);
      if (mvpKey !== boundMvpKey) {
        renderPass.setBindGroup(
          0,
          this.mvpUniformManager.updateMVPUniforms(renderable, geometry, frameData),
        );
        boundMvpKey = mvpKey;
      }
      if (renderable.geometryId !== boundGeometryId) {
        renderPass.setVertexBuffer(0, geometry.vertexBuffer);
        renderPass.setIndexBuffer(geometry.indexBuffer, geometry.indexFormat);
        boundGeometryId = renderable.geometryId;
      }
      renderPass.drawIndexed(geometry.indexCount);
    }
  }

  // Which materials occlude is their family's call (MaterialFamily.depth)
  private casters(frameData: FrameData): CasterDraw[] {
    const casters: CasterDraw[] = [];
    for (const renderable of frameData.renderables) {
      if (!renderable.castShadow) continue;
      const family = this.families.of(renderable.material.materialType);
      const depth = family?.depth;
      if (family && depth?.castsCharacterShadow(renderable.material)) {
        casters.push({
          renderable,
          family,
          depth,
          cutout: depth.shadowCutout(renderable.material),
          clips: depth.clips(renderable.material),
        });
      }
    }
    return casters;
  }

  private cameraBuffer(): GPUBuffer {
    return this.bufferManager.createCustomBuffer(persistent('character_shadow_camera'), {
      type: BufferType.UNIFORM,
      size: 64,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  private ensureCameraBindGroup(): GPUBindGroup {
    this.cameraBindGroup ??= this.createCameraBindGroup(
      'character_shadow_camera_bind_group',
      this.cameraBuffer(),
    );
    return this.cameraBindGroup;
  }

  private cameraLayout(): GPUBindGroupLayout {
    return this.bindGroupManager.createBindGroupLayout(
      persistent('character_shadow_camera_layout'),
      {
        entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }],
        label: 'character_shadow_camera_layout',
      },
    );
  }

  private pipelineRequest(
    family: MaterialFamily,
    cutout: boolean,
    dissolve: boolean,
  ): RenderPipelineRequest {
    return {
      key: `${family.materialType}:${cutout ? 'cutout' : 'solid'}${dissolve ? ':dissolve' : ''}`,
      describe: () => this.describePipeline(family, family.depth!, cutout, dissolve),
    };
  }

  private describePipeline(
    family: MaterialFamily,
    depth: FamilyDepthHooks,
    cutout: boolean,
    dissolve: boolean,
  ): GPURenderPipelineDescriptor {
    const mvpLayout = this.bindGroupManager.getBindGroupLayout('mvpBindGroupLayout');
    if (!mvpLayout) {
      throw new Error('MVP bind group layout not found for the character shadow pipeline');
    }

    let shaderModule = this.shaderModules.get(family);
    if (!shaderModule) {
      shaderModule = this.device.createShaderModule({
        label: 'character_shadow_shader',
        code: `${gltfMorphingShader}\n${gltfSkinningShader}\n${depth.clipWgsl()}\n${characterShadowShader}`,
      });
      this.shaderModules.set(family, shaderModule);
    }
    const label = `character_shadow${cutout ? '_cutout' : ''}${dissolve ? '_dissolve' : ''}`;
    const cutoutLayout = cutout
      ? getOrCreateCharacterShadowCutoutBindGroupLayout(this.bindGroupManager)
      : getOrCreateEmptyBindGroupLayout(this.bindGroupManager);
    const bindGroupLayouts = dissolve
      ? [mvpLayout, this.cameraLayout(), cutoutLayout, depth.clipLayout()]
      : cutout
        ? [mvpLayout, this.cameraLayout(), cutoutLayout]
        : [mvpLayout, this.cameraLayout()];
    const fragmentEntry = dissolve
      ? cutout
        ? 'fs_cutout_dissolve'
        : 'fs_dissolve'
      : cutout
        ? 'fs_cutout'
        : undefined;

    return {
      label: `${label}_pipeline`,
      layout: this.device.createPipelineLayout({
        label: `${label}_pipeline_layout`,
        bindGroupLayouts,
      }),
      vertex: {
        module: shaderModule,
        entryPoint: dissolve ? 'vs_dissolve' : cutout ? 'vs_cutout' : 'vs_main',
        buffers: [createGltfVertexBufferLayout()],
      },
      fragment: fragmentEntry
        ? { module: shaderModule, entryPoint: fragmentEntry, targets: [] }
        : undefined,
      // Cull nothing: hair cards and skirts are open surfaces, and culling either face of them
      // punches holes in the occluder. Acne is handled by the depth bias below plus the
      // shading's normal offset.
      primitive: { topology: 'triangle-list', cullMode: 'none', frontFace: 'ccw' },
      depthStencil: {
        format: this.targets.getShadowFormat(),
        depthWriteEnabled: true,
        depthCompare: 'less',
        depthBias: 2,
        depthBiasSlopeScale: 2.5,
      },
    };
  }
}
