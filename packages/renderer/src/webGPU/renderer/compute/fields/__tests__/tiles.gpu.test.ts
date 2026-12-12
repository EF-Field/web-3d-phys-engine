import { beforeAll, describe, expect, it } from 'vitest';
import {
  fieldOf,
  type FieldJob,
  type FieldProgram,
  type FieldReadback,
} from '../../../../../frame/fields';
import { HeadlessCompute } from '../../HeadlessCompute';
import { FieldStage } from '../FieldStage';

let compute: HeadlessCompute;

beforeAll(async () => {
  compute = await HeadlessCompute.create(() => [new FieldStage()]);
});

const program: FieldProgram = {
  id: 'field_tiles_test',
  fragments: new Map([['main.wgsl', '@compute @workgroup_size(64)\nfn idle() {}\n']]),
  fields: ['a', 'b', 'c'],
  params: {},
  begin: [],
  step: [],
};
const grid = [10, 3, 9] as const;
const cells = grid[0] * grid[1] * grid[2];
const cellOf = (x: number, y: number, z: number) => x + grid[0] * (y + grid[1] * z);

function job(id: number, extra: Partial<FieldJob>): FieldJob {
  return { entityId: id, key: 'tiles', program, cells, params: {}, steps: 0, ...extra };
}

async function read(id: number, readback: Omit<NonNullable<FieldJob['readback']>, 'done'>) {
  let done!: (copy: FieldReadback) => void;
  const copy = new Promise<FieldReadback>((resolve) => (done = resolve));
  await compute.run({ fields: [job(id, { readback: { ...readback, done } })] });
  return copy;
}

describe('FieldStage tiles', () => {
  it('reads a span of fields, sums over the grid and the cells of tiles', async () => {
    const a = Float32Array.from({ length: cells }, (_, i) => i);
    const b = Float32Array.from({ length: cells }, (_, i) => 0.5 * i);
    await compute.run({
      fields: [
        job(1, {
          write: new Map([
            ['a', a],
            ['b', b],
            ['c', new Float32Array(cells)],
          ]),
        }),
      ],
    });
    const copy = await read(1, {
      fields: ['b'],
      sums: ['a', 'b'],
      tiles: {
        grid,
        size: [4, 4, 4],
        corners: Int32Array.from([0, 0, 0, 8, 1, 7]),
        fields: ['b', 'a'],
      },
      clear: [],
    });
    expect(Array.from(fieldOf(program, cells, copy.state, 'b', copy.first))).toEqual(Array.from(b));
    const total = (cells * (cells - 1)) / 2;
    expect(copy.sums[0]).toBeCloseTo(total, 0);
    expect(copy.sums[1]).toBeCloseTo(total / 2, 0);
    // Field b of the second tile, then field a of the first; cells past the grid read 0
    const at = (f: number, t: number, x: number, y: number, z: number) =>
      copy.tiles[(f * 2 + t) * 64 + x + 4 * (y + 4 * z)];
    expect(at(1, 0, 3, 2, 1)).toBe(cellOf(3, 2, 1));
    expect(at(0, 1, 1, 1, 1)).toBe(0.5 * cellOf(9, 2, 8));
    expect(at(0, 1, 2, 0, 0)).toBe(0);
    expect(at(0, 1, 0, 2, 0)).toBe(0);
  });

  it('sets the cells of tiles inside the grid and nothing else', async () => {
    await compute.run({
      fields: [job(2, { write: new Map([['c', new Float32Array(cells).fill(-1)]]) })],
    });
    const values = Float32Array.from({ length: 64 }, (_, i) => i + 1);
    await compute.run({
      fields: [
        job(2, {
          scatter: {
            grid,
            size: [4, 4, 4],
            corners: Int32Array.from([8, 0, 7]),
            fields: ['c'],
            values,
          },
        }),
      ],
    });
    const copy = await read(2, { clear: [] });
    const c = fieldOf(program, cells, copy.state, 'c', copy.first);
    for (let z = 0; z < grid[2]; z++) {
      for (let y = 0; y < grid[1]; y++) {
        for (let x = 0; x < grid[0]; x++) {
          const inside = x >= 8 && z >= 7;
          const expected = inside ? 1 + (x - 8) + 4 * (y + 4 * (z - 7)) : -1;
          expect(c[cellOf(x, y, z)]).toBe(expected);
        }
      }
    }
  });
});
