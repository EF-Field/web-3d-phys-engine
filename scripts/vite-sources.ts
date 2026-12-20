import { resolve } from 'path';
import type { Alias, Plugin, PluginOption } from 'vite';
import { gltfLoader, wgslLoader } from './vite-asset-loaders.ts';
import { lowerDecorators } from './vite-decorators.ts';

// What each package's source may import of the others (its tests included), the one table the
// vite and vitest configs take their aliases from. A package new to the workspace gets a row
// here and a `paths` entry in the root tsconfig, nothing in any config.
const IMPORTS = {
  animation: [],
  factory: [],
  physics: [],
  workers: [],
  kernels: ['physics'],
  renderer: ['ecs', 'animation', 'workers', 'kernels', 'physics'],
  ecs: ['renderer', 'animation', 'factory', 'workers', 'kernels', 'physics'],
  reaction: ['ecs', 'renderer', 'animation', 'factory', 'workers', 'kernels', 'physics'],
  hgrp: ['ecs', 'renderer', 'animation', 'factory', 'workers', 'kernels', 'physics'],
  wuwa: ['ecs', 'renderer', 'animation', 'workers', 'kernels', 'physics'],
  'web-client': [
    'hgrp',
    'wuwa',
    'reaction',
    'ecs',
    'renderer',
    'animation',
    'factory',
    'workers',
    'kernels',
    'physics',
  ],
} as const satisfies Record<string, readonly string[]>;

export type SourcePackage = keyof typeof IMPORTS;

const sourceOf = (name: string) => resolve(import.meta.dirname, '../packages', name, 'src');

/** The aliases of the packages named: `@name` and `@name/…`, straight to their source. */
export function sourceAliases(names: readonly SourcePackage[]): Alias[] {
  return names.flatMap((name) => [
    { find: new RegExp(`^@${name}/(.*)`), replacement: `${sourceOf(name)}/$1` },
    { find: new RegExp(`^@${name}$`), replacement: sourceOf(name) },
  ]);
}

/** The aliases package `name` resolves: its own (the app has none) and those it may import. */
export function aliasesOf(name: SourcePackage): Alias[] {
  return sourceAliases(name === 'web-client' ? IMPORTS[name] : [name, ...IMPORTS[name]]);
}

/**
 * Packages that ship ES modules without declaring them (no "type": "module", extensionless
 * specifiers), which Node cannot load: a vitest config lists them as `server.deps.inline`, so
 * Vite transforms them like source.
 */
export const UNDECLARED_ES_MODULES = ['@noname0310/mmd-parser', '@dimforge/rapier3d-simd'];

/**
 * What loading renderer or ecs source takes: the decorators lowered, `.wgsl` and `.gltf`
 * imports inlined, and packages with a .wasm file served so that it loads.
 */
export function sourcePlugins(): PluginOption[] {
  return [lowerDecorators(), wgslLoader(), gltfLoader(), wasmModules()];
}

// Vite's dependency pre-bundling copies a package's scripts but leaves its .wasm import pointing
// back into the package, so the module binds to one copy of the glue code and the app calls
// another. Such a package is served as it is.
function wasmModules(): Plugin {
  return {
    name: 'wasm-modules',
    config: () => ({ optimizeDeps: { exclude: ['@dimforge/rapier3d-simd'] } }),
  };
}
