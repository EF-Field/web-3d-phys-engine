import { buildPermutationTable } from 'simplex-noise';
import type { Block, KernelModule } from './module';

// The 32 gradients of 4D simplex noise, four numbers each, in the order the `simplex-noise`
// package indexes them by a permuted byte modulo 32: one coordinate zero, the others ±1
const GRADIENTS = (() => {
  const gradients: number[] = [];
  for (let zero = 0; zero < 4; zero++) {
    for (let signs = 0; signs < 8; signs++) {
      let bit = 4;
      for (let k = 0; k < 4; k++) {
        if (k === zero) {
          gradients.push(0);
        } else {
          gradients.push(signs & bit ? -1 : 1);
          bit >>= 1;
        }
      }
    }
  }
  return gradients;
})();

/** The tables of one noise function in a module's memory, for the `simplexNoise4` kernel. */
export interface SimplexTables {
  perm: Block;
  grad: [Block, Block, Block, Block];
}

/**
 * The tables of the noise function `createNoise4D(random)` of the `simplex-noise` package
 * makes from the same `random`: the kernel given them returns that function's values.
 */
export function simplexTables(module: KernelModule, random: () => number): SimplexTables {
  const permutation = buildPermutationTable(random);
  const perm = module.take(permutation.length);
  perm.u8().set(permutation);
  const component = (k: number) => {
    const block = module.take(permutation.length * 4);
    const values = block.f32();
    for (let i = 0; i < permutation.length; i++)
      values[i] = GRADIENTS[(permutation[i] % 32) * 4 + k];
    return block;
  };
  return { perm, grad: [component(0), component(1), component(2), component(3)] };
}
