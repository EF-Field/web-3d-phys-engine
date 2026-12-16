import { KernelCall } from '@kernels/kernel';
import { simplexNoise4Vector } from '@kernels/library';
import { loadKernels } from '@kernels/load';
import { Table } from '@kernels/table';
import RAPIER from '@dimforge/rapier3d-simd-compat';
import { vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { PropFacts } from '../props/facts/facts';
import { emptyInput } from '../props/protocol';

describe('the eddies of the air', () => {
  it('are the same field a point at a time and on the noise kernel', async () => {
    await RAPIER.init();
    const kernels = await loadKernels();
    const facts = new PropFacts(RAPIER);
    facts.take({ ...emptyInput(), dt: 0.4 });
    const eddies = facts.eddies(1);
    const tables = facts.eddyTables(kernels);
    const count = 200;
    const table = new Table(kernels, { point: 3, swirl: 3 }, count);
    table.count = count;
    for (let row = 0; row < count; row++) {
      table.plane('point', 0)[row] = Math.sin(row * 1.7) * 6;
      table.plane('point', 1)[row] = Math.cos(row * 0.9) * 3 + 3;
      table.plane('point', 2)[row] = Math.sin(row * 0.31 + 2) * 6;
    }
    new KernelCall(kernels, simplexNoise4Vector)
      .set({
        frequency: eddies.frequency,
        offset: eddies.offsets.flat(),
        w: eddies.phase,
        perm: tables.perm.address,
        grad: tables.grad.map((block) => block.address),
        point: table.addresses('point'),
        out: table.addresses('swirl'),
      })
      .run(0, table.rows);
    const swirl = vec3.create();
    let span = 0;
    for (let row = 0; row < count; row++) {
      eddies.at(
        swirl,
        [0, 1, 2].map((k) => table.plane('point', k)[row]) as [number, number, number],
      );
      for (let k = 0; k < 3; k++) {
        span = Math.max(span, Math.abs(swirl[k]));
        expect(table.plane('swirl', k)[row]).toBeCloseTo(swirl[k], 3);
      }
    }
    expect(span).toBeGreaterThan(0.5);
  });
});
