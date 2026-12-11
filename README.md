# web-3d-phys-engine

A WebGPU renderer and an entity-component-system game engine, written in TypeScript, with a
stylized character viewer built on top of them.

Originally created by [yorshka20](https://github.com/yorshka20/web-3d-phys-engine); modified and maintained by [KawakazeNotFound](https://github.com/EF-Field/web-3d-phys-engine).

## What is in here

- **A forward WebGPU renderer**: sorted flat draw lists, pipelines cached by a semantic key,
  dependency injection through TC39 native decorators, KTX2 / Basis texture transcoding, glTF
  loading through glTF-Transform, HDR environment lighting, shadows, bloom, tonemapping and
  temporal and FXAA anti-aliasing.
- **A composable WGSL shader system**: a shader is a source file plus a list of fragments; its
  parameters are declared once and the WGSL struct, the CPU packer and the GPU buffer are derived
  from that declaration. Material families compile to permutations, so a disabled feature is
  neither bound nor declared.
- **An ECS engine**: a `World` with priority-ordered systems split into a fixed-timestep logic loop
  and a variable-rate render loop, string-keyed components, object pooling and a worker pool.
- **An animation package with no GPU or ECS dependency**: clip sampling, a pose graph (clip /
  1D blend / state machine), humanoid retargeting, a face rig and locomotion built from a clip set.
- **A character viewer** (`packages/hgrp` + the web client's viewer stage): it reads a published
  character asset set (models, materials, clips, effects, gameplay data) through a manifest and
  assembles entities from it, with a React workbench for browsing characters, clips, lighting and
  materials. The asset set and the converter that produces it are not part of this repository.

## Layout

```
packages/
  animation/    clips, pose graph, humanoid solver, face rig, locomotion (no GPU, no ECS)
  renderer/     WebGPU renderer, shader system, asset loading, canvas layer base
  ecs/          World, components, systems (including the render systems)
  hgrp/         the character asset set: manifest, cooked formats, readers, prefabs
  web-client/   Vite app: entry points, demo stages, the viewer stage and its React UI
  gltf-samples/ git submodule of the Khronos glTF sample models (optional)
docs/           design records: toolchain, frame contract, glTF sample coverage
```

Dependencies flow one way: `web-client → hgrp → ecs → renderer → animation`. Nothing is built
as a package; cross-package imports go through the `@ecs/*`, `@renderer/*`, `@animation/*` and
`@hgrp/*` aliases straight to source. `CLAUDE.md` is the detailed architecture map.

## Getting started

Requirements: Node.js 21+, pnpm, and a browser with WebGPU (current Chrome or Edge; Safari and
Firefox behind their WebGPU settings).

```bash
pnpm install
pnpm dev            # Vite dev server on http://localhost:5173
```

`index.html` is the development entry with every demo stage behind `?stage=` (`gltfModel`,
`hgrp`, ...); `hgrp.html` is the viewer-only page. The glTF stage fetches the Khronos samples
from a CDN by default; `git submodule update --init` checks them out locally instead.

```bash
pnpm typecheck      # tsc over every package
pnpm lint           # oxlint
pnpm format         # oxfmt
pnpm build          # typecheck + vite build of the web client

pnpm --filter @web-3d-phys-engine/renderer test
pnpm --filter @web-3d-phys-engine/ecs test:run
pnpm --filter @web-3d-phys-engine/animation test
pnpm --filter @web-3d-phys-engine/hgrp test
pnpm --filter @web-3d-phys-engine/web-client test
```

Tests run per package with Vitest; there is no root test script.

## License

The source code is MIT licensed (see `LICENSE`). The license covers this repository's code only
and grants no rights in any third-party assets, trademarks or data derived from them.
