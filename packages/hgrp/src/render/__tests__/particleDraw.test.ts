import { mat4 } from 'gl-matrix';
import { describe, expect, it, vi } from 'vitest';
import {
  FrameData,
  PARTICLE_INSTANCE,
  PARTICLE_INSTANCE_FLOATS,
  ParticleBatch,
  RenderData,
} from '@renderer/frame/types';
import { createHGRPMaterialFromPreset } from '../material';
import { WebGPUMaterialDescriptor } from '@renderer/material/types';
import { particlePipelineState } from '@renderer/webGPU/core/pipeline/particlePipeline';
import { createParticleInstanceBufferLayout } from '@renderer/webGPU/core/pipeline/vertexLayouts';
import { MaterialFamilies } from '@renderer/webGPU/core/materialFamily';
import { createHGRPMaterialFamily } from '../family';
import { deriveHGRPShaderModule } from '../shaderModules';
import { shaderFragmentRegistry } from '@renderer/webGPU/core/shaders/registry';
import {
  buildDrawLists,
  isParticleDraw,
  TransparentDrawItem,
} from '@renderer/webGPU/renderer/frame/DrawListBuilder';

// The HGRP family's layout tables read the WebGPU flag constants at import
vi.hoisted(() => {
  Object.assign(globalThis, { GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 } });
});

const material: WebGPUMaterialDescriptor = {
  materialType: 'normal',
  albedo: { r: 1, g: 1, b: 1, a: 1 },
  metallic: 0,
  roughness: 1,
  emissive: { r: 0, g: 0, b: 0, a: 1 },
  emissiveIntensity: 0,
  alphaMode: 'blend',
  blendMode: 'premultiplied',
  doubleSided: true,
};

const families = new MaterialFamilies([createHGRPMaterialFamily()]);

function batch(key: string, z: number, sortingOrder = 0, sortingFudge = 0): ParticleBatch {
  return {
    batchKey: key,
    entityId: -1,
    materialKey: `mat_${key}`,
    material,
    mode: 'billboard',
    alignment: 'view',
    pivot: [0, 0, 0],
    flip: [0, 0, 0],
    lengthScale: 2,
    velocityScale: 0,
    sheetTiles: [1, 1],
    vertexStreams: ['position', 'normal', 'color', 'uv'],
    count: 1,
    instances: new Float32Array(PARTICLE_INSTANCE_FLOATS),
    sortingOrder,
    sortingFudge,
    center: [0, 0, z],
    worldMatrix: mat4.create(),
  };
}

function blendMesh(key: string, z: number, renderOrder = 0): RenderData {
  const worldMatrix = mat4.fromTranslation(mat4.create(), [0, 0, z]);
  return {
    entityId: 0,
    type: 'mesh',
    geometryId: `geo_${key}`,
    geometryData: {
      vertices: new Float32Array(0),
      indices: new Uint16Array(0),
      vertexCount: 0,
      indexCount: 0,
      vertexFormat: 'full',
      primitiveType: 'triangle-list',
      bounds: { min: [0, 0, 0], max: [0, 0, 0] },
    },
    uniformKey: `mesh_${key}`,
    worldMatrix,
    normalMatrix: mat4.create(),
    material: { ...material, blendMode: 'straight' },
    materialKey: `mat_${key}`,
    renderOrder,
    castShadow: false,
  };
}

// Camera at the origin looking down -z: distance in front = -z
function frame(renderables: RenderData[], particles: ParticleBatch[]): FrameData {
  return {
    scene: { camera: { viewMatrix: mat4.create() } },
    renderables,
    particles,
    instances: [],
  } as unknown as FrameData;
}

function label(item: TransparentDrawItem): string {
  return isParticleDraw(item) ? item.particle.batchKey : item.renderable.uniformKey;
}

describe('particle draws in the transparent list', () => {
  it('interleaves batches with blend meshes back to front', () => {
    const { transparent } = buildDrawLists(
      frame(
        [blendMesh('near', -2), blendMesh('far', -10)],
        [batch('mid', -5), batch('farthest', -20)],
      ),
      families,
    );
    expect(transparent.map(label)).toEqual(['farthest', 'mesh_far', 'mid', 'mesh_near']);
  });

  it('ranks sortingOrder ahead of distance', () => {
    const { transparent } = buildDrawLists(
      frame([blendMesh('near', -2)], [batch('far_on_top', -20, 1), batch('far', -15)]),
      families,
    );
    expect(transparent.map(label)).toEqual(['far', 'mesh_near', 'far_on_top']);
  });

  it('biases the distance by sortingFudge (lower draws later)', () => {
    // 'behind' sits 3 units further back, but a fudge of -5 reads as 2 nearer
    const { transparent } = buildDrawLists(
      frame([], [batch('front', -10), batch('behind', -13, 0, -5)]),
      families,
    );
    expect(transparent.map(label)).toEqual(['front', 'behind']);
  });

  it('skips empty batches and keys pipelines by state, not by batch', () => {
    const empty = { ...batch('empty', -1), count: 0 };
    const { transparent } = buildDrawLists(
      frame([], [batch('a', -3), batch('b', -4), empty]),
      families,
    );
    expect(transparent.map(label)).toEqual(['b', 'a']);
    const [a, b] = transparent;
    expect(a.pipelineKey).toBe(b.pipelineKey);
    expect(a.pipelineKey).toContain('particle_unlit_shader');
  });
});

describe('HGRP effect materials on particles', () => {
  it('draw their particle permutation, keyed by the vertex streams', () => {
    const vfx = createHGRPMaterialFromPreset(
      'fx',
      'M_fx',
      {
        shader: 'HGRP/Effect/VFXBaseV2',
        textures: { _SampleTex0: 'mask.png' },
        floats: { _SurfaceType: 1, _SrcBlend: 1, _DstBlend: 10, _UseSampleTex0: 1 },
        ints: {},
        colors: {},
      },
      (file) => file,
    );
    const state = particlePipelineState(
      {
        ...batch('fx', -1),
        material: vfx,
        materialKey: vfx.materialKey,
        vertexStreams: ['position', 'normal', 'color', 'uv', 'uv2', 'custom1'],
      },
      families,
    );
    expect(state.shaderId).toBe(
      `hgrp_vfxbase_particle_shader@uv-uv2-custom1${vfx.customShaderId!.slice('hgrp_vfxbase_shader'.length)}`,
    );
    // The particle expansion, never the glTF mesh stage
    const module = deriveHGRPShaderModule(state.shaderId)!;
    expect(module.includes).toContain('core/particle_expand.wgsl');
    expect(module.includes).not.toContain('core/gltf_skinning.wgsl');
  });
});

describe('the late transparent queue', () => {
  const vfx = (name: string, floats: Record<string, number>) =>
    createHGRPMaterialFromPreset(
      'fx',
      name,
      {
        shader: 'HGRP/Effect/VFXBaseV2',
        textures: {},
        floats: { _SurfaceType: 1, _SrcBlend: 1, _DstBlend: 10, ...floats },
        ints: {},
        colors: {},
      },
      (file) => file,
    );

  it('draws the after-DOF materials after every other walk, whatever their order', () => {
    const late = vfx('M_late', { _RenderTransparentAfterDOF: 1 });
    const after = vfx('M_after', { _RenderTransparentAfterDistortion: 1 });
    const lists = buildDrawLists(
      frame(
        [blendMesh('near', -1, 5)],
        [
          { ...batch('late_near_first', -2, -10), material: late, materialKey: late.materialKey },
          { ...batch('late_far', -30), material: late, materialKey: late.materialKey },
          { ...batch('after', -1), material: after, materialKey: after.materialKey },
        ],
      ),
      families,
    );
    expect(lists.transparent.map(label)).toEqual(['mesh_near']);
    expect(lists.afterDistortion.map(label)).toEqual(['after']);
    expect(lists.late.map(label)).toEqual(['late_near_first', 'late_far']);
  });
});

describe('particle instance buffer layout', () => {
  it('matches PARTICLE_INSTANCE and the WGSL instance locations', () => {
    const layout = createParticleInstanceBufferLayout();
    expect(layout.arrayStride).toBe(PARTICLE_INSTANCE_FLOATS * 4);
    expect(layout.stepMode).toBe('instance');

    // core/particle_instance.wgsl: `@location(n) inst_<name>: <type>`
    const wgsl = shaderFragmentRegistry.get('core/particle_instance.wgsl')!;
    const declared = new Map(
      Array.from(wgsl.matchAll(/@location\((\d+)\)\s+inst_(\w+):\s*([\w<>]+)/g)).map((m) => [
        Number(m[1]),
        { name: m[2], type: m[3] },
      ]),
    );
    const componentsOf: Record<string, number> = { f32: 1, 'vec3<f32>': 3, 'vec4<f32>': 4 };
    const formatComponents: Record<string, number> = { float32: 1, float32x3: 3, float32x4: 4 };

    const attributes = Array.from(layout.attributes);
    expect(attributes.map((a) => a.shaderLocation).sort((x, y) => x - y)).toEqual(
      Array.from(declared.keys()).sort((x, y) => x - y),
    );
    for (const attribute of attributes) {
      const field = declared.get(attribute.shaderLocation)!;
      const camel = field.name.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());
      expect(attribute.offset, field.name).toBe(
        PARTICLE_INSTANCE[camel as keyof typeof PARTICLE_INSTANCE] * 4,
      );
      expect(formatComponents[attribute.format], field.name).toBe(componentsOf[field.type]);
    }
    // The record's fields tile it: the last one ends at the stride
    const end = Math.max(...attributes.map((a) => a.offset + formatComponents[a.format] * 4));
    expect(end).toBeLessThanOrEqual(layout.arrayStride);
  });
});
