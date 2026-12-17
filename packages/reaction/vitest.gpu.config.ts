import { defineConfig } from 'vitest/config';
import { aliasesOf, sourcePlugins } from '../../scripts/vite-sources.ts';
import { gpuTestConfig } from '../../scripts/vitest-gpu.ts';

// The package's kernels (`gpu/`) against their CPU references, run by the renderer's compute
// stages: its sources and loaders, which the node suites do not need.
export default gpuTestConfig(
  defineConfig({
    plugins: sourcePlugins(),
    resolve: { alias: aliasesOf('reaction') },
  }),
);
