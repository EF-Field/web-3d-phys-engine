# Asset Loading

Loading an asset is kept apart from creating its GPU resources: the loader reads files and
registers CPU-side data, the managers build GPU resources from it on first draw.

- **`AssetLoader`** (`core/AssetLoader.ts`, static) is the one entry for loading: glTF / glb
  models (`loadGLTFModelFromURL`, `loadGLB`), their clips (`loadGLTFClips`), textures, and a
  model whose materials a material family builds (`loadFamilyModel`: its textures registered
  under their sources' ids, then the glb with the family's materials; an asset id already
  registered or loading is not loaded again). It registers what it loads with `AssetRegistry`
  (`core/AssetRegistry.ts`: descriptors, references, dependencies).
- **The CPU-heavy part runs on the engine's worker pool**: the asset service
  (`src/assets/worker/service.ts`) decodes glTF documents into the engine's arrays, transcodes
  KTX2 and decodes images, results coming back by transfer. `AssetLoader.useWorkers` hands the
  loader the pool (`packages/workers`), so `@gltf-transform` stays off the main thread.
- **Where a cooked file comes from** is the asset set (`src/assets/set/`): `openAssetSet` over an
  `AssetManifest`, each file loose at its URL or in a pack read through a `PackReader`. A
  character set's own side (its file kinds, readers) is its package's (`@hgrp/assets`, the wuwa
  stage's manifest).
- PMX models load through `core/PMXLoader.ts` (mmd-parser), apart from it; the PMX stages are
  dormant.
