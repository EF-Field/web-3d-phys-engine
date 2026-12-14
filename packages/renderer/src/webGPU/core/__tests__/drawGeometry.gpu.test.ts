import { beforeAll, describe, expect, it } from 'vitest';
import type { GeometryData } from '../../../geometry';
import { HeadlessCompute } from '../../renderer/compute/HeadlessCompute';
import { ServiceTokens } from '../decorators';
import { drawGeometryId } from '../drawOwnership';

let compute: HeadlessCompute;

beforeAll(async () => {
  compute = await HeadlessCompute.create(() => []);
});

function triangles(count: number): GeometryData {
  return {
    vertices: new Float32Array(count * 3 * 8),
    indices: new Uint16Array(Array.from({ length: count * 3 }, (_, i) => i)),
    vertexCount: count * 3,
    indexCount: count * 3,
    vertexFormat: 'full',
    primitiveType: 'triangle-list',
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
  };
}

describe('a draw’s geometry', () => {
  it('is built once for its data, and anew under the same id when the data is replaced', () => {
    const geometries = compute.service(ServiceTokens.GEOMETRY_MANAGER);
    const id = drawGeometryId({ entityId: 7, geometryId: 'mesh_7' });
    const first = triangles(1);
    const built = geometries.drawGeometry(id, first);
    expect(geometries.drawGeometry(id, first)).toBe(built);
    const grown = triangles(4);
    const rebuilt = geometries.drawGeometry(id, grown);
    expect(rebuilt).not.toBe(built);
    expect(rebuilt.indexCount).toBe(12);
    expect(rebuilt.vertexBuffer).not.toBe(built.vertexBuffer);
    expect(geometries.drawGeometry(id, grown)).toBe(rebuilt);
  });
});
