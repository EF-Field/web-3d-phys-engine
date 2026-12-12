import { resolve } from 'path';
import { defineConfig } from 'vitest/config';
import { gltfLoader, wgslLoader } from '../../scripts/vite-asset-loaders.ts';
import { lowerDecorators } from '../../scripts/vite-decorators.ts';
import { gpuTestConfig } from '../../scripts/vitest-gpu.ts';

const source = (name: string) => [
  {
    find: new RegExp(`^@${name}/(.*)`),
    replacement: resolve(import.meta.dirname, `../${name}/src/$1`),
  },
  { find: new RegExp(`^@${name}$`), replacement: resolve(import.meta.dirname, `../${name}/src`) },
];

// The package's kernels (`gpu/`) against their CPU references, run by the renderer's compute
// stages: its sources and loaders, which the node suites do not need.
export default gpuTestConfig(
  defineConfig({
    plugins: [lowerDecorators(), wgslLoader(), gltfLoader()],
    resolve: {
      alias: ['reaction', 'ecs', 'renderer', 'animation', 'factory', 'physics'].flatMap(source),
    },
  }),
);
