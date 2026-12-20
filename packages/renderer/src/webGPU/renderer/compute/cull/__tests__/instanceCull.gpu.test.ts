import { mat4 } from 'gl-matrix';
import { beforeAll, describe, expect, it } from 'vitest';
import { perspectiveProjection } from '../../../../../frame/sceneDepth';
import { buildInstanceCullSet } from '../../../../../frame/instanceCull';
import {
  type InstanceBatch,
  type InstanceCullSet,
  MESH_INSTANCE,
  MESH_INSTANCE_FLOATS,
} from '../../../../../frame/types';
import type { GLTFMaterial } from '../../../../../assets/GltfModel';
import { ServiceTokens } from '../../../../core/decorators';
import { HeadlessCompute } from '../../HeadlessCompute';
import { type CullView, cullViewBuffers, InstanceCullStage } from '../InstanceCullStage';

let compute: HeadlessCompute;

beforeAll(async () => {
  compute = await HeadlessCompute.create(() => [new InstanceCullStage()]);
});

const unitBox = { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] };
const at = (x: number, y: number, z: number, scale = 1) =>
  mat4.scale(mat4.create(), mat4.fromTranslation(mat4.create(), [x, y, z]), [scale, scale, scale]);

function batch(set: InstanceCullSet, draw: number, indexCount: number): InstanceBatch {
  return {
    batchKey: `b${draw}`,
    entityId: set.entityId,
    geometryId: `g${draw}`,
    geometryData: {
      vertices: new Float32Array(0),
      indices: new Uint16Array(indexCount),
      vertexCount: 0,
      indexCount,
      vertexFormat: 'full',
      primitiveType: 'triangle-list',
      bounds: { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
    },
    materialKey: 'm',
    material: { materialType: 'gltf' } as GLTFMaterial,
    records: { kind: 'culled', set, draw },
  };
}

// From the origin down -z, 60° tall, on a 720 pixel high target
function cameraView(): CullView {
  const projection = perspectiveProjection(mat4.create(), Math.PI / 3, 16 / 9, 0.1, 1000);
  const view = mat4.lookAt(mat4.create(), [0, 0, 0], [0, 0, -1], [0, 1, 0]);
  return {
    name: 'camera',
    viewProj: mat4.multiply(mat4.create(), projection, view),
    pixelScale: (projection[5] * 720) / 2,
  };
}

describe('InstanceCullStage', () => {
  it('keeps what the view sees, in each draw range, counted into its indirect draw', async () => {
    const set = buildInstanceCullSet('cull_test', 7, [
      // In view, behind the camera, in view
      { bounds: unitBox, matrices: [at(0, 0, -10), at(0, 0, 10), at(1, 0, -20)] },
      // Under a pixel at its distance, in view, far off to the side
      { bounds: unitBox, matrices: [at(0, 0, -500, 0.001), at(0, 0, -5), at(500, 0, -5)] },
    ]);
    await compute.run({
      instances: [batch(set, 0, 36), batch(set, 1, 12)],
      cullViews: [cameraView()],
    });

    const buffers = cullViewBuffers(compute.service(ServiceTokens.BUFFER_MANAGER), set, 'camera');
    const args = new Uint32Array(await compute.read(buffers.args));
    expect(Array.from(args.subarray(0, 10))).toEqual([36, 2, 0, 0, 0, 12, 1, 0, 0, 0]);

    const records = new Float32Array(await compute.read(buffers.records));
    const z = (slot: number) => records[slot * MESH_INSTANCE_FLOATS + MESH_INSTANCE.row2 + 3];
    // Draw 0's range is slots 0..2, draw 1's from slot 3: kept instances fill each from its start
    expect([z(0), z(1)].sort((a, b) => a - b)).toEqual([-20, -10]);
    expect(z(3)).toBe(-5);
  });
});
