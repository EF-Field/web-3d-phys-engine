import { describe, expect, it } from 'vitest';
import { KeptGrid } from '../KeptGrid';
import { Scope, Selection } from '../Scope';
import { SpatialGrid } from '../SpatialGrid';

// 20 000 leaves over 40 m, cells a leaf (0.04 m), four leaves (0.16 m) and half a metre across:
// what a 60 Hz step lays out has to fit well within a millisecond
const COUNT = 20000;
const positions = new Float32Array(COUNT * 3);
let seed = 5;
for (let i = 0; i < positions.length; i++) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  positions[i] = (seed / 2 ** 32 - 0.5) * (i % 3 === 1 ? 3 : 40);
}

// The fastest of several batches: other suites running beside this one only ever slow a batch
function perRun(run: () => void): number {
  for (let i = 0; i < 20; i++) run();
  let best = Infinity;
  for (let batch = 0; batch < 10; batch++) {
    const start = performance.now();
    for (let i = 0; i < 20; i++) run();
    best = Math.min(best, (performance.now() - start) / 20);
  }
  return best;
}

describe('spatial grid speed', () => {
  it('lays out 20k points within a millisecond', () => {
    const fine = new SpatialGrid(0.04);
    const middle = new SpatialGrid(0.16);
    const wide = new SpatialGrid(0.5);
    fine.build(COUNT, positions);
    const times = {
      'build 0.04 m': perRun(() => fine.build(COUNT, positions)),
      'build 0.5 m': perRun(() => wide.build(COUNT, positions)),
      'coarsen 0.04 → 0.16 m': perRun(() => middle.coarsen(fine, 4)),
      'cell of every point, 0.5 m': perRun(() => {
        for (let i = 0; i < COUNT; i++) {
          wide.cellAt(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
        }
      }),
      'close pairs, 0.5 m': perRun(() => {
        let n = 0;
        wide.pairs(() => n++);
      }),
    };
    for (const [name, ms] of Object.entries(times)) {
      console.log(`[spatial] ${name}: ${ms.toFixed(3)} ms`);
    }
    expect(times['build 0.04 m']).toBeLessThan(1);
    expect(times['build 0.5 m']).toBeLessThan(1);
  });
});

// 230 000 leaves lying over 40 m in columns 0.08 m across: far more than a step could lay out
// anew. What a step changes of them and looks for among them has to go by how much that is
describe('kept grid speed', () => {
  it('goes by what is in the scope, not by what there is', () => {
    const count = 230000;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed / 2 ** 32 - 0.5) * 40;
    };
    const grid = new KeptGrid(0.08, { planar: true, ordered: true });
    for (let i = 0; i < count; i++) grid.put(i, next(), 0, next(), next());
    const selection = new Selection();
    const near = new Scope().sphere(0, 0, 0, 1);
    const wide = new Scope().sphere(0, 0, 0, 15);
    let moving = 0;
    const times = {
      'select 1 m of 230k': perRun(() => grid.selectThings(near, selection)),
      'select 15 m of 230k': perRun(() => grid.selectThings(wide, selection)),
      'move 3000 of 230k': perRun(() => {
        for (let k = 0; k < 3000; k++) grid.put(moving++ % count, next(), 0, next(), next());
      }),
    };
    for (const [name, ms] of Object.entries(times)) {
      console.log(`[spatial] ${name}: ${ms.toFixed(3)} ms`);
    }
    expect(times['select 1 m of 230k']).toBeLessThan(0.1);
    expect(times['move 3000 of 230k']).toBeLessThan(1);
  });
});
