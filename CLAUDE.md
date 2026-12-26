# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Common Development Commands

Package manager is **pnpm only** — never npm or yarn. Shell is zsh.

```bash
pnpm install

# Optional: gltf-samples is a git submodule (KhronosGroup/glTF-Sample-Assets, ~1.5GB shallow).
# The gltf stage fetches sample models at runtime from VITE_GLTF_SAMPLES_BASE (web-client/.env:
# a jsDelivr CDN URL pinned to the submodule commit). To serve this local checkout instead,
# point the var at it via /@fs in web-client/.env.development.local (gitignored).
# Builds and CI never need the submodule; its URL is SSH on purpose so deploy providers
# (Vercel) skip cloning it — see the comment in .gitmodules.
git submodule update --init

# Type checking (root tsc --noEmit over all packages via the root tsconfig)
pnpm typecheck

# Linting and formatting
pnpm lint          # oxlint over the repo (.oxlintrc.json)
pnpm lint:fix
pnpm format        # oxfmt over packages/*/src + scripts (.oxfmtrc.json)
pnpm format:check

# Build (root tsc + vite build of web-client)
pnpm build

# Dev server — do NOT launch it yourself: this is a frontend app, the terminal
# shows no useful logs. Ask the user to run it and report browser behavior.
pnpm dev
```

### Tests

**Vitest is the only test runner** (Jest was removed 2026-12-03). There is **no root `test`
script** and no root vitest config — tests run per package. Every source package has a Vitest
setup (`packages/<name>/vitest.config.ts`, node environment, the aliases of what the package
may import, `aliasesOf('<name>')`): ecs (+ setup file), renderer (the ecs loaders), animation,
factory, physics, workers (their own alias only), kernels (+ physics), reaction (what its
`core/` reaches: physics, kernels, workers and, of ecs, the spatial grid alone), hgrp and wuwa
(the engine packages they sit on, never each other) and web-client (the stage modules' pure data
resolution):

```bash
pnpm --filter @web-3d-phys-engine/ecs test:run        # all ecs tests
pnpm --filter @web-3d-phys-engine/ecs test            # watch mode
pnpm --filter @web-3d-phys-engine/ecs exec vitest run src/core/pool/__tests__/PoolMemoryLeakTest.test.ts   # single file
pnpm --filter @web-3d-phys-engine/ecs exec vitest run -t "name pattern"                                    # single test
pnpm --filter @web-3d-phys-engine/hgrp exec vitest run src/render   # HGRP material contract, shaders, family (green)
pnpm --filter @web-3d-phys-engine/renderer test       # everything (green)
pnpm --filter @web-3d-phys-engine/animation test      # pose graph, humanoid solver, face rig
pnpm --filter @web-3d-phys-engine/web-client test     # hgrp gameplay data resolution
pnpm --filter @web-3d-phys-engine/web-client test:assets   # every local HGRP character loaded and taken under control (HGRP_CHARACTERS=a,b narrows)
pnpm --filter @web-3d-phys-engine/hgrp test           # the asset set, formats and readers
pnpm --filter @web-3d-phys-engine/factory test        # factory simulation: layout, graph, tick
pnpm --filter @web-3d-phys-engine/reaction test       # reaction core: enthalpy, ledger, states, fire
pnpm --filter @web-3d-phys-engine/physics test        # physics formulas: drag laws, grid sampling
pnpm --filter @web-3d-phys-engine/kernels test        # the wasm kernels against the physics formulas
pnpm --filter @web-3d-phys-engine/workers test        # the worker pool over in-process endpoints
pnpm --filter @web-3d-phys-engine/wuwa test           # wuwa formats, readers, prefabs, material family
pnpm --filter @web-3d-phys-engine/wuwa exec vitest run src/render   # wuwa material family and shaders
pnpm --filter @web-3d-phys-engine/ecs test:gpu        # the GPU factory tick against the CPU reference
pnpm --filter @web-3d-phys-engine/ecs test:speed      # timed suites, alone (the spatial grid's 1 ms budget)
pnpm --filter @web-3d-phys-engine/reaction test:gpu   # the surface kernels against the CPU step
```

`test:assets` boots the HGRP stage in Chromium on the machine's own GPU (`vitest.assets.config.ts`;
SwiftShader loses its device compiling the character shaders) against the gitignored converted set,
and for every character does what entering control mode does — the model, every clip its
locomotion and skills play, every skill effect, their pipelines compiled — failing on anything the
stage throws or logs as an error. It is skipped without a set. Run it after a re-cook.
Its `leafFire` suite is the smoke test of burning (`pnpm --filter @web-3d-phys-engine/web-client
exec vitest run --config vitest.assets.config.ts leafFire --reporter=verbose`, about a minute and a half on an idle
machine): ten thousand leaves on fire under a character's strikes, held to no error, no value that is
no number, and the logic tick's budget. Run it when the reactions, the air or the loose props change.
`leafFireBall` beside it burns a ball of leaves an attractor holds while the character walks and casts;
what it looks for comes by chance, so run it a few times.

Tests that load a converted glb (clip sampling, root motion, gait speeds, the humanoid binding)
live in renderer's `assets/__tests__/`: they need the glTF import, which is the renderer's, and
the animation package must not import it.

Test infrastructure caveats:

- Vitest and its tooling (`vitest`, `@vitest/*`, `jsdom`; the SWC decorator lowering) are root
  devDependencies, Vitest on the same Vite as the app (no second Vite in the lockfile); the package
  configs and test files resolve them from there.
- Any vitest config that loads renderer/ecs source needs the shared `wgslLoader`/`gltfLoader`
  plugins from `scripts/vite-asset-loaders.ts` and `lowerDecorators` from `scripts/vite-decorators.ts`, taken together as `sourcePlugins()` (`scripts/vite-sources.ts`; ecs's config uses them; web-client's vite config
  imports the same module — don't fork a second copy).
- Several directories named `test/` contain manual console-logging harnesses, not real tests
  (`renderer/src/webGPU/core/pipeline/test/`, `renderer/src/webGPU/core/shaders/test/`). The
  pipeline harness takes its mocks from `vitest` (`vi.fn`) but is not a suite Vitest collects
  (its files are not named `*.test.ts`).

### Verifying a change

1. `pnpm typecheck`
2. `pnpm lint`
3. `pnpm --filter @web-3d-phys-engine/ecs test:run` (when ecs is touched);
   `pnpm --filter @web-3d-phys-engine/hgrp exec vitest run src/render`
   (when the HGRP material contract, its shaders or the material family are touched);
   `pnpm --filter @web-3d-phys-engine/wuwa exec vitest run src/render` (the wuwa family)
4. WGSL (when shaders or the HGRP contract are touched): `HGRP_WGSL_OUT=<dir> pnpm --filter
   @web-3d-phys-engine/hgrp exec vitest run src/render/__tests__/shaderCatalog` writes every composed HGRP
   permutation, the pass shaders of each and the outline, then `for f in <dir>/*.wgsl; do naga "$f"; done` validates them offline (`naga` from
   `cargo install naga-cli`) — a WGSL error otherwise surfaces only in the browser. The wuwa
   family likewise (when its shaders are touched): `WUWA_WGSL_OUT=<dir> pnpm --filter
   @web-3d-phys-engine/wuwa exec vitest run src/render/__tests__/shaderCatalog`, then `naga` over
   `<dir>/*.wgsl`
5. `pnpm --filter @web-3d-phys-engine/web-client exec vite build` — catches resolution/bundling
   errors that typecheck cannot
6. Rendering behavior can only be confirmed in the browser — ask the user to check.
   **A change the user could see in the HGRP stage — shading, rendering, animation, physics,
   gameplay, tuned values — is not committed until the user has confirmed it in the browser**
   (user rules, 2026-09-03: “没修好禁止提交”; 2026-12-12: “没目验不能提交，这是绝对规则”). No
   agent commits one as "browser check pending" on its own; the details are the kb's. Leave it in the working tree, hand over
   the exact things to look at, commit after the OK. Contract/tooling changes that provably
   leave the picture identical (tests, dump) may commit as before.

## One Problem, One Commit — Never Commit an Attempt

User rule, 2026-09-03 (“别一个问题四五个commit反复revert或者repeat”), after exactly that
happened to a metal-shading fix: three commits for one bug that was still broken.

- **A fix is committed once, after it works.** Not when it typechecks, not when the reasoning
  looks right, not "so the work isn't lost". Until the user confirms, it lives in the working
  tree.
- **An attempt that turns out wrong is edited in place, not committed on top.** No follow-up
  commit, no revert commit, no `fix the fix`. The history should show one commit per problem,
  describing the fix that actually worked.
- **If an attempt already got committed, `reset` back and force-push** — do not stack
  corrections (see the git conventions below). Keep the changes in the working tree
  (`git reset --mixed <last good>`) so the work survives for another pass.
- **This applies to the workbook too.** Record the root cause and the fix that worked. Do NOT
  narrate the failed attempts, the v5→v6→v7 archaeology, or "then I tried X and it was still
  wrong" — that is noise in a file meant to be read later. A wrong turn earns a line only when
  it leaves a *reusable* lesson (a measurement method, a tool that lies to you, a class of bug
  worth a regression test); write the lesson, not the story.
- **Shader/code comments likewise carry no attempt history.** See the comment-style section:
  a comment says why the code is the way it is, never which versions preceded it.

### Commit in stages, don't split after the fact

User rule, 2026-12-07 (“改动都应该阶段性提交 … 别浪费时间在拆分上”), after an afternoon
went into carving one working tree into six per-problem commits.

- **Commit as each piece of work is confirmed**, not in one batch at the end. When unsure how
  fine a commit should be, mark the point with a lightweight `git tag` snapshot and keep
  going; later `git reset --mixed <tag>` (the tree is kept) and commit from there.
- **Never hand-split intertwined intermediate state.** If changes were not separated as they
  were made, commit them together — no hunk-by-hunk staging, temp worktrees or reconstructed
  in-between file versions.
- **Only the last commit of a change has to build.** Intermediate commits need not typecheck
  or pass tests; the final commit of each change must (the "Verifying a change" steps).
- Snapshot tags are scratch: delete them once committed, never push them.

## High-Level Architecture

### Monorepo layout and module resolution (read this first)

Eleven source packages plus an asset submodule:

- `packages/ecs` — ECS core plus all game components/systems (including the render *systems*).
- `packages/animation` — animation data and evaluation, no GPU and no ECS: the clip model and
  sampling (`clip/`), the Unity humanoid solver and retargeting (`humanoid/`), what fits a clip's
  face to a model it was not baked on (`retarget/`, rewritten once as the clip loads), the face rig
  (`facial/`), the pose graph (`graph/`: definition, compiled program, phase sync, pose
  accumulator), cutscenes (`cutscene/`: the data a real-time cutscene is played from — actors, shots,
  sounds, lines, screen cues over one timeline, in SI units and the engine's frame — and what its
  plain tracks say at a time) and locomotion (`locomotion/`: the measurements — root motion, gait speed,
  takeoff, a whole set's `measureLocomotion` — and the locomotion state machine built from
  a clip set by role, `graph.ts`). ecs's `entities/controlledCharacter.ts` puts an entity
  under the player's keys with such a set (`takeCharacterControl` / `releaseCharacterControl`); `entities/roamer.ts` sets
  a body of any skeleton going about on its own with three loops (`roam`; the set's enemies). `AnimatedModel` (`rig.ts`) is the model as animation sees it; the renderer's
  `GLTFModel` extends it. The glTF importer of clips (`convertGLTFAnimations`,
  `attachGLTFClips`) stays in the renderer's `assets/`.
- `packages/physics` — the physics formulas every other package shares, pure functions in SI
  units that import no package: the physical constants (`constants.ts`, reached as `Physics.const`;
  the GPU kernels get the same values generated, reaction `gpu/wgslConstants.ts`), frame-rate independent smoothing
  (`relax.ts`), the laws of force fields (`field/`: a plane field's uniform acceleration, a point
source's radial one with a soft core; `Physics.Field.accelerationAt`), fluid drag (`fluid/`: the law and its exact step in `drag.ts`, one file per
  shape for its C_d·A and forces — `plate`, `box`, `sphere`, `upright` — the momentum a body
  sweeps into the air `sweep.ts`, a wall's skin friction `wall.ts`), wind motors
  (`wind/`: the air a ball or a box of wind blows at a point), the shapes things act on
  (`volume/`: sphere, cylinder, capsule, box — containment, bounds, volume), throws (`motion/launch.ts`: the velocity that lands a body
  at a point, aimed through drag), blows that break a body (`impact/`: the impulse a striker passes on, how the pieces burst), a tumbling box against a plane (`contact/`), a thin lens' circle of confusion (`optics/`) and the grids
  (`grid/staggered.ts`: staggered-grid sampling; `grid/uniform.ts`: the volume of a shape in each
  cell). A formula a second package needs lives here, never as a copy; world
  units are converted at the caller. Callers import only the namespace, `import { Physics } from
  '@physics'`, so every call names the subset it comes from (`Physics.Fluid.Plate.force`,
  `Physics.Grid.Staggered.velocityAt`). Design: the kb's `design/physics/physics-package.md`.
- `packages/kernels` — batch kernels on the CPU, no GPU and no ECS: tables of rows in a
  WebAssembly module's memory (`table.ts`: a column is one or more planes of one `f32` a row,
  so a kernel reads four neighbouring rows as one vector) and the kernels that work on them
  (`kernel.ts`: a kernel is an exported name and a params layout, `KernelCall` its params
  block; `library.ts` declares the ones the module holds — staggered-grid and cell-field
  sampling, 4D simplex noise matching `simplex-noise`, flight through air, a dying spin's turn,
  a force field's source over the points it reaches, boxes meeting a plane each). The module is Rust
  (`crate/`, `wide` over simd128, no wasm-bindgen) and is checked in prebuilt
  (`wasm/kernels.wasm`; `pnpm --filter @web-3d-phys-engine/kernels build:wasm` rebuilds it,
  the only step that needs cargo) and `loadKernels` (`load.ts`) instantiates it through Vite's
  `.wasm?init` import: fetched in a page or a worker, read from the file in a test — one in
  the `node` environment, since under jsdom Vitest transforms as for a browser and the import
  fetches a URL no server answers. No row's result depends on another's, so a run of rows
  is a unit of work (`cutRows`). A kernel repeats a formula of `packages/physics` in `f32` and
  its test holds it to that formula. It imports no package; ecs's prop simulation runs the
  flying props' step and the air grid's velocity on it (`PropWorld.kernels`). Design: the
  kb's `design/compute/compute-jobs.md`.
- `packages/workers` — the engine's worker pool, no GPU and no ECS: `WorkerPool` (`pool.ts`:
  services shared by the least busy worker or leased to one caller) and what a worker runs to
  offer them (`serve.ts`), over comlink. It imports no package; callers import `@workers/pool` /
  `@workers/serve`. Which services there are is not its business: the table is ecs's and the
  app's (see the renderer section).
- `packages/factory` — the factory-building simulation, no GPU and no ECS: grid placement
  (`layout.ts`), the layout compiled into flat arrays (`graph.ts`: belt lines, building slots,
  recipes, port links), the running state (`state.ts`) and the deterministic fixed-step tick
  (`tick.ts`: produce + offer / accept / commit phases, node-parallel by construction — it is
  the reference the GPU tick is checked against). `FactoryWorld` (`world.ts`) recompiles after
  an edit and carries the state over; edits and recipe pins wait for `sync()`. At runtime the GPU
  ticks: the tick's kernels and the table names are the package's (`gpu/`: one `.wgsl` per phase,
  `program.ts` — WGSL constants generated from the TS ones), handed to the renderer in each
  `FactoryJob` as a `FactoryTickProgram` (`@renderer/frame/factory`), which renderer
  `compute/factory/` registers on first sight and runs beside its own table access and emit
  kernels (`shaders/compute/factory/`); the renderer still never imports factory. `state` is
  its read-back mirror: ecs's `factoryJob` stops the GPU, reads back, syncs and re-uploads on an
  edit. Content comes in as `FactoryRules`; the package imports no other package.
- `packages/reaction` — the reaction engine (heat, phase, burning; the design is the kb's
  `design/reaction/reaction-engine.md`). `core/` is pure and imports no package but `@physics` and ecs's spatial grid (`@ecs/core/spatial`, which holds no ECS types): the substance
  table (`substance.ts`: bulk properties grouped thermo / surface / mechanics, compiled into an
  enthalpy curve per substance), a lumped carrier of conserved quantities (`body.ts`: a mass per
  substance and one enthalpy; temperature and the phase split are derived by `equilibrate`, so
  melting and boiling are plateaus of the curve and not rules), the medium a body sits in and its
  contact laws (`medium.ts`), what passes between carriers as channels one settlement works out
  (`channel.ts`: a `Carrier` reads out a `Store` per conserved quantity, a `Link` joins two; the
  design is the kb's `design/reaction/structure.md`), irreversible reactions as table rows (`process.ts`), states derived
  from the quantities with enter / exit thresholds (`state.ts`) and the step (`step.ts`:
  sub-stepped, every flow booked in the body's ledger). `content/standard.ts` is the first table.
  A thick body is several such carriers, layers from its surface to its middle with heat links
  between them (`layers.ts`; the system cuts them by the exchange at the surface, and only the
  outermost meets the world).
  `solver/` holds the grid kernels as CPU references (conservative exchange, Jacobi,
  virtual-pipe flow) and the step of a network of carriers of one conserved quantity
  (`network.ts`: what heat contacts, layers and the conductor network settle through), `surface/` the ground as a carrier (a grid of cells holding a layer of
  liquid over a slab; `coupling.ts`: bodies shed onto the cells under them and stand in the
  layer through the body contact laws) and `electric/` the conductor network (charge, Joule
  heat by energy, breakdown arcs).
  `air/` holds the air as a carrier with a place (a 3D grid of well-mixed cells and the flow
  between them; set as the scene's `air`, every body and the ground sample the cells they lie in
  and settle with those: `sampleAir` / `depositIntoAir` / `giveToAir`, then `advanceAir`; its flow is the scene's medium
  field: `air/momentum.ts` gives it impulses, `Push`, and reads its velocity at a point, and
  `core/drag.ts` is the force it puts on what it flows past; `air/window.ts` moves the grid by whole cells as a window on an atmosphere without end, what it leaves and what it comes to cover crossing the boundary, and `AirWindowSystem` keeps it on the player's character (`air.absorb`: a layer along the open boundary where the flow is brought to the atmosphere's); `ecs/worldFlow.ts` lays the air in the scene and `AirMomentumSystem` runs it: its flow goes out as ecs's
  `AirFlowComponent`, and what the characters' moves do to the world by their momentum (sweeps: ecs's
  `WorldActionsComponent`, written by the combat `MotionEffectSystem`; blasts, by `BurstSystem`) comes in as pushes; the body forces of the
  casts — magic: pulls, kicks, and the force fields laid in the world as entities of their own
  (`ForceFieldComponent`, type `areaEffect`, laid by `createWorldEffect`, removed by `LifecycleSystem` when their
  time is up) — reach the loose props, through `PropActionSystem`, and of them only a field's damping the air,
  a force over a body of still air being held by the pressure it raises).
  `world/` holds a scene's reactions with no ECS in them: the step over carriers (`step.ts`), the
  loose props that react as a store its callers command and read reports of (`props.ts`: each a
  carrier of its own in the box it takes where it lies), and where
  the step runs (`reactions.ts`: `Reactions`, on `ReactionMediumComponent.reactions` — here, or
  on a leased worker, `remote.ts` / `world.ts` over `protocol.ts`, the air's cells in shared
  memory and the air itself still stepped by the GPU on the main thread).
  `ecs/` holds the components and the system (`ReactionSystem`, logic, `SystemPriorities.REACTION`;
  who touches whom and whose flame reaches whom it finds each update from where the bodies
  rest, `core/geometry.ts`; heat laid in the scene as an area effect, ecs's `HeatFieldComponent` — a
  cast's `heat` effect or a stage's — reaches the bodies within it as a bath through
  `HeatFieldSystem`; a field of loose props tagged with what they are made of,
  `ReactivePropsComponent`, has the props heat reaches react, each a carrier of its own for as
  long as it is hot — `ReactivePropsSystem` — the flames of the bodies burning within one cell of
  the ground standing as one fire that washes and lights what is near (`core/fire.ts`), and
  `FlameViewSystem` draws the fires over the burning ones)
  and imports `@ecs`; ecs never imports reaction. `render/` holds what reacting matter is drawn
  with: the package's own WGSL (`render/shaders/`, include paths `reaction/<file>`), the
  parameter schemas and the shader modules, handed to the renderer as a `ShaderLibrary`
  (`RendererExtensions.shaderLibraries`: shaders for the renderer's standard material that
  another package supplies; unlike a `MaterialFamily` it defines no material and binds
  nothing). `gpu/` holds the solvers that run on the GPU: the ground surface's kernels
  (`surface.wgsl`), their field and parameter tables (`surfaceProgram.ts`, a `FieldProgram`)
  and `SurfaceField`, which hands the renderer a `FieldJob` each frame. The GPU's copy is the
  authority and the CPU `Surface` its mirror: what the CPU side did to the mirror goes up as a
  change, a copy read back replaces the mirror with the changes since put on top. The CPU step
  (`substepSurface`) stays the reference the kernels are tested against
  (`gpu/__tests__/*.gpu.test.ts`, `test:gpu`). Its bench is the `reaction` stage.
- `packages/renderer` — WebGPU renderer, shared canvas-layer base (`src/base/`), and the legacy
  CPU rayTracing subsystem. Material families the engine does not define plug in through
  `MaterialFamily` (`webGPU/core/materialFamily.ts`), handed to the renderer at creation
  (`RendererExtensions`); their descriptors join the frame contract's material unions by
  augmenting `FamilyMaterialDescriptors` (`material/types.ts`). A published asset set of any
  family is the renderer's too (`assets/set/`): `AssetSet` / `openAssetSet` over an
  `AssetManifest` (each file's `FileLocation`: loose at its URL or in a pack), the packs read
  through a `PackReader` (`packReaderOf`, `unsealBlob`, `importPackKey`; zstd through
  `zstddec`) — the one way a cooked file is located and read.
- `packages/hgrp` — the Arknights: Endfield asset set on the engine: the set's own side of the
  published set (`assets/`: the file-kind table of its manifest, `HGRPAssetSet extends AssetSet`
  — `filesOf` a kind, the effect library's `vfxSource` — the character sources, the weapon
  library and the roster), what a set's
  characters share (`content.ts`: `HGRPContent` — the set, the weapon library, `HGRPEffects`,
  the battle and gameplay setting reads), the cooked files' types (`formats/`, the effect
  triggers' `vfxTriggers.ts` among them; the battle contract a
  set delivers is described in `packages/hgrp/docs/battle-contract.md`), the pure readers
  that translate them into engine vocabulary (`readers/`: combat, movement, squad, skill
  timelines, effect actions, skill spawns and cameras, locomotion sets, Animator controllers;
  every number a reader yields comes from a cooked file), the numbers the data does not carry
  and the set needs, ours (`physique/`: body type builds, weapon masses, a character's own build
  — physical quantities in SI — and apart from them the gain, the factors by which moves push
  harder than real ones), the prefabs that assemble entities from that data (`prefabs/`: character, weapon, Animator
  playback, clip / display / weapon effects, world weapons, light rig, skills — each takes the
  `HGRPContent` and an `HGRPCharacter`, never stage state; `lifecycle.ts` loads and unloads a
  character, and `HGRPCharacter.reset()` forgets what loading built) and the Unity → engine frame
  conventions (`frames.ts`: the x mirror, `Quaternion.Euler`, sRGB), and the HGRP material
  family the renderer draws it with (`render/`: the material contract tables in `material/`,
  the family's own WGSL in `shaders/` — the same include paths as the renderer's, resolved
  through the family — the module factory, binder, bind group layouts and forward stages,
  the Unity CompareFunction its materials' depth tests are read from, `unityCompareFunction`;
  `createHGRPMaterialFamily` is registered by the stage that boots the renderer). `formats/`
  and `readers/` never import `render/`. It imports
  ecs / renderer / animation and none of them imports it. The web-client HGRP stage keeps only
  the viewer: roster and layout (`HGRPStageCharacter extends HGRPCharacter`), when a character
  shows and what it enters with, modes, the light page, URL automation, looks.
- `packages/wuwa` — the Wuthering Waves character set on the engine: the cooked preset's
  format (`formats/preset.ts`; a preset of another contract version is refused), the readers
  (`readers/wardrobe.ts`: the body, catalog and items the ecs wardrobe dresses from), the
  prefabs that build a character from the set (`prefabs/`: the model and its materials through
  `AssetLoader.loadFamilyModel`, its parts and sections, the wardrobe's dressed body, carried
  attachments and their clips, the clip graph, material swaps) and the wuwa material family
  (`render/`: the material descriptor and layers in `material/`, its own WGSL in `shaders/`, the
  binder and bind group layouts, its forward stage and passes — the depth pre-draw, the bangs'
  HETA passes, the through passes — and the render settings, whose `calibration` holds the
  values the shader dump does not; `createWuwaMaterialFamily` is registered by the stage that
  boots the renderer). It imports ecs / renderer / animation and none of them imports it; the
  web-client wuwa stage holds the set's manifest and asset set (`stages/wuwa/`) and the viewer.
- `packages/web-client` — Vite app: entry points, demo stages, the character stages' React
  workbench.
- `packages/gltf-samples` — git submodule of Khronos glTF sample assets (no package.json).
- The asset converter (export → the formats `packages/hgrp` and `packages/wuwa` read, clip bake,
  KTX2 encoding) lives in the private repository `hgrp-cook`, beside this checkout; it writes into
  the gitignored `packages/web-client/assets/hgrp/` and `assets/wuwa/`. Its format docs (clip files, humanoid clips)
  live there too.

**Nothing is ever built as a package.** All cross-package imports go through the `@ecs/*` /
`@renderer/*` / `@animation/*` / `@factory/*` / `@physics/*` / `@kernels/*` / `@workers/*` / `@reaction/*` / `@hgrp/*` / `@wuwa/*` aliases straight to source; the workspace packages are one compilation unit split
across directories. Package-name imports (`@web-3d-phys-engine/*`) do not appear in source, and
ecs/renderer deliberately declare no workspace dependency on each other (doing so created a pnpm
cyclic-dependency warning). `packages/renderer`'s `main: dist` + `tsc -b` build script is
vestigial — nothing consumes `dist`.

Aliases are declared in **two places that must stay in sync**: root `tsconfig.json` `paths`
(what the type checker resolves) and the table in `scripts/vite-sources.ts` (`IMPORTS`: what
each package's source may import of the others), from which web-client's vite config and every
package's vitest config take theirs (`aliasesOf('<package>')`; `sourcePlugins()` is the
decorator lowering and the `.wgsl` / `.gltf` loaders together). A new package is a `paths` entry
and a row of that table, no edit to any config.

TypeScript uses `module: ESNext` + `moduleResolution: bundler`. Why (and why NodeNext doesn't
work here, and how to handle a dependency whose `exports` map blocks deep type imports) is
documented in `docs/toolchain.md` — read it before touching module/resolution settings.

### The ecs ↔ renderer coupling

Target rule: dependencies flow one way — `web-client → {hgrp, wuwa, reaction} → ecs → renderer →
animation → (third-party only)`; ecs, hgrp and web-client also import animation and factory directly
(`packages/factory`, like animation, imports no other package; the renderer never imports it);
`packages/physics`, `packages/kernels` and `packages/workers` import no other package and any package may import them; an `@hgrp`
or `@wuwa` import anywhere but web-client is a layering violation, and hgrp and wuwa never
import each other. `packages/animation`
imports no other package: a `@renderer` / `@ecs` import there is a layering violation.
The renderer owns its input vocabulary (`geometry/`, `assets/`, `material/`, `frame/` — the
`FrameData` contract lives in `@renderer/frame/types`), and its only remaining `@ecs` imports are
inside the legacy `rayTracing/` subsystem. Old ecs paths re-export the moved types as
**transitional shims** (removal tracked as Phase 1.5 in the local architecture roadmap). Treat
any new renderer→ecs import as a layering violation, not a convenience.

### ECS package

- **Neighbour searches go through one spatial grid** (`core/spatial/`): `SpatialGrid`, a sparse
  uniform grid refilled each step and sorted by cell (CSR, typed arrays, no allocation once
  grown; planar columns, volumes visited once per query, close pairs, coarser grids derived
  from finer ones), and `SpatialIndex`, the grids of a step by population, each laid out on its
  first query after its owner says it `moved`. `KeptGrid` is for what is there in numbers and
  mostly lies still (the leaf heaps): kept between steps, its things put and removed one at a
  time. None holds an ECS type, so the prop worker
  and reaction's `core/` use them too. No second hash grid is written anywhere.
  **What acts somewhere iterates a scope, never the whole field**: whoever knows where something
  acts this step lays it as boxes in a `Scope`, and a pass goes through what `select` /
  `selectCells` give for it, its own exact test on top. What changed is handed over as a list
  (`FieldOutput.written` / `restated`, `PropRows.restated`), never found by looking at
  everything. A pass that does work on every thing (the flight of all that flies, a self-check)
  says why in its comment. Design: the kb's `design/engine-architecture/spatial-scope.md`.
  The world's entities are searched through `SpatialGridComponent` (a system `track`s a
  population: components, types, how an entity is placed; `near` / `grid` / `members` read the
  step's grid) and `SpatialGridSystem` (SPATIAL_GRID: starts each step); the dormant 2D gameplay
  systems search the screen-plane populations of `systems/screenPopulations.ts`.
- **A field of loose props is composed of modules** (`systems/physics/props/modules/`): columns
  every module reads (`PropRows`: pose, velocity, and which module holds each prop, changed only
  through `give`) and one `PropModule` for each way props are or thing they do together (in free
  motion `Flight`, plates, or `Tumbling`, solid boxes; at rest `Heap` or `Lying`; `Clusters`,
  `Embodied`, `Crowd`, `Fading`), each answering the stages of a call for the props it
  holds. Modules hand props on by role (`PropRoles`), never naming one another; a cluster is in
  turn an `Arrangement`, a `Cohesion` and a `Burst`. `RigidPropsComponent.modules` says which a
  field has, `FieldModules` builds them, `PropStages` runs the stages. A new kind of behaviour is
  a module, never a subclass or a branch on the kind of prop. Design: the kb's
  `design/physics/prop-pile-review.md`. The rest of `props/` goes by where it runs and what it
  answers: `main/` the main thread's side, `simulation/` the world in the worker and its step,
  `facts/` what acts on the props this call, `models/` how each physics level answers it; at the
  root only what both threads read (`protocol.ts`, `view.ts`, the backends).
- **Anything with a mesh can break**: `makeBreakable` (`entities/breakable.ts`) gives an entity —
  a glTF model, an engine shape or a mesh of its own — its `BreakableComponent`: the mesh cut into boxes of a given size off the main thread,
  once a mesh and size, with the mass, the threshold (N·s), the energy it bursts with (J/kg), the shards' density and lifetime;
  hgrp's `makeHGRPBreakable` only names the parts and colours of a set's body for it.
  `ShatterSystem` breaks it and knows no striker: what lands is a `DealtAction`
  (`WorldActionsComponent`: a `sweep`, `kick` or `blast`, or a `blow` — a mass at a velocity, a
  projectile's hit — each against the threshold; `shatter`, laid as a `WorldEffect`, whatever
  the threshold). Who reacts to a break reads `ShardsComponent` (which body, what impulse, where).
  The shards are a field of loose props handed over as a `PropTable`, of the modules `Tumbling`,
  `Lying` and `Fading` (`modules: { motion: 'box', lifetime }`): rows on the kernels with no rapier
  bodies.
- **Sounds** (`audio/`, `systems/audio/`): an entity sounds an event of a `SoundBank` through
  `requestSound` / `createSoundAt` (`entities/sound.ts`), and says lines through its
  `SpeakerComponent`'s `cues`; `SpeakerSystem` decides which line is said, `SoundSystem` plays by
  the one `SoundPlayer`, heard from the active camera. A skill's sounds are actions of
  `SkillSpawnSystem` (`sound`, `voice`, `hit`), those a clip names by its AnimationEvents
  `ClipSoundSystem`'s (`ClipSoundsComponent`), and what is said with nothing asked of anyone
  `IdleTalkSystem`'s. A speaker's mouth follows its recording (`FacialComponent.speech`). None of it
  knows a game: a set's reader gives the events (`audio/events.ts`) and voices. How loud: `audio/volumes.ts`.
- **A physical effect is an entity, laid through one entry**: `createWorldEffect`
  (`entities/areaEffects/worldEffect.ts`; `WorldEffect`: blast, impulse, field, heat, wave, wind, air
  blade, in SI) is what a cast, a projectile's hit or a stage calls; each effect's own system runs
  it and none knows who set it off. A move lays one through a cast's `lay` effect
  (`CastEffectSystem`), and which move lays what is a row of hgrp's `HGRP_MOVE_EFFECTS`
  (`readers/castEffects.ts`): giving a move an explosion is a row there, never new code. Design:
  the kb's `design/physics/area-effects.md`.
- **A body is dressed from a wardrobe** (`wardrobe/outfit.ts`, `entities/wardrobe.ts`): a complete
  body, items worn over it by slot (`Outfit`: slot → item id), each item mesh nodes of the model
  it comes from (its source). `dressBody` draws of each source the nodes of its items worn and of
  the body the triangles they leave showing (an item's `hides` bitmap, `replaces` regions; a node's
  `under` table has what covers the body cover it too), computed when the outfit changes, never per
  frame; every source and the body follow the leading source's shared joints
  (`PoseSourceComponent.follows`). An outfit is named by its items through `outfitOf` (the
  catalog's slots, what an unnamed slot wears given); a worn model's skin is brought to the
  wearer's tone by `skinToneRatio` (`wardrobe/skin.ts`); `releaseUnwornSources` takes off stage
  the wardrobe's sources nothing wears any more. A model that moves as another skeleton does,
  carried on it or not, is `createSocketedModel` with a `poseSource` (`node` / `local` optional).
  None of it knows a game: a set's reader gives the body, the
  catalog and the items (wuwa: `readers/wardrobe.ts`). Design: the kb's
  `design/wuwa-assets/part-assembly.md`.
- **A cutscene plays through one entry**: `playCutscene` / `endCutscene` (`entities/cutscene.ts`)
  take the entities cast as its actors over — where they stand, what poses them, whether they are
  seen — and put all of it back. Its `CutsceneComponent` holds the one clock, which
  `CutsceneSystem` moves on; the actors are posed as any `SequenceComponent` is, the shots shown by
  `SequenceCameraSystem`. Everything is a function of that time, so a seek is `seek(t)` and nothing
  else. Design: the kb's `design/animation/cutscene.md`.
- **A run of the world can be recorded and taken again** (`core/replay/`: `ReplaySession`, on
  `World.replay`): the seed, every step's delta, the player's input, the application's commands and
  the steps asynchronous results were taken at make the log; a driver plays it step by step. So
  what moves or is drawn by chance takes `world.replay.random()`, never `Math.random()`; a system that takes a
  worker's result asks `arrived(channel)`; the player's input goes through `Input3DSystem`'s
  `dispatch`, never a DOM listener of a system's own; what the player does to a run by the UI is a
  `defineCommand`. Sound is real time: a driven world is silent, and nothing that waits on it may
  draw from the replay's random numbers. Design: the kb's `tasks/26-capture-and-recording-export/design.md`.
- `World` (`packages/ecs/src/core/ecs/World.ts`) is the coordinator — there is no separate
  SystemManager. Systems register with a `SystemPriorities` value (lower = earlier;
  per-group ranges `group * 1000`, step 10 inside a group, so a new system takes a free value
  without shifting the others; SPATIAL_GRID=0 … PHYSICS=3000 … RENDER=19000, see
  `packages/ecs/src/constants/systemPriorities.ts`; no two systems that depend on each other
  share a value) and a `systemType` of `'logic' | 'render' | 'both'`, which routes them into `updateLogic` /
  `updateRender`. `World` is a pseudo-singleton (`World.instance`); constructing a second one
  returns a broken object.
- Components are keyed by **static `componentName` string**, not class identity. A component
  the scene holds once (its actions, its air, its grids) is read through `world.single(C)`, on
  whichever entity carries it.
- **Object pooling is load-bearing**: `PoolManager` + `ObjectPool` with `reset()`/`recreate()`.
  Pooled entity/component classes are registered in the hardcoded lists in
  `packages/ecs/src/core/pool/constants.ts` (`EntityPoolList`, `ComponentPoolList`). A new pooled
  component **must** be added there, or `world.createComponent` silently falls back to plain
  construction. Those lists are ecs's own classes; another package's are pooled by the world
  on request, `World.poolComponents(classes)`: a package lists its classes in one place
  (reaction: `ecs/components.ts`, `REACTION_COMPONENTS`; hgrp: `components.ts`,
  `HGRP_COMPONENTS`, which the HGRP stage pools) and its system bundle names them
  (`SystemBundle.components`), so they are pooled as the bundle is added; a stage that lays
  such a component before any bundle calls `poolComponents` itself. A removed entity's
  components all go back to their pools, so one of a class with no pool warns.
- Workers: `WorkerPoolManager` + `general.worker.ts` (imported with `?worker`) handle collision
  and ray-tracing tasks.

### Frame loop (who calls whom)

`web-client`'s `Game` is a façade; `GameLoop` (`packages/web-client/src/game/GameLoop.ts`) runs
**two decoupled loops**:

- **Logic**: a `setTimeout` chain at `logicFrameRate` driving a **fixed-timestep accumulator**
  (capped by `maxFramesToSkip`/`maxAccumulator` to prevent spiral-of-death); timestep size is
  delegated to `PerformanceSystem`. Calls `world.updateLogic(dt)`.
- **Render**: `requestAnimationFrame` (uncapped by default), variable timestep, calls
  `world.updateRender(dt)` — and **it also feeds the logic accumulator**, so logic time only
  advances while frames are presented.

Per frame: render systems run in priority order, ending at `WebGPURenderSystem` (`SystemPriorities.RENDER`),
which extracts per-entity render data, assembles `FrameData`, and calls
`WebGPURenderer.render(dt, frameData)`.

### Renderer package

- **DI via TC39 stage-3 native decorators** (`experimentalDecorators: false` — the modern
  decorator API, not the legacy one). **Injection is automatic, registration is explicit**
  (2026-09-03): a class declares what it needs with `@Inject(ServiceTokens.X) accessor y!: T`,
  and a service registers itself with `@Injectable(ServiceTokens.X)` when its class is
  defined, the container constructing it on first resolve; `RENDERER_SERVICES` in
  `webGPU/core/services.ts` is the one list of services (referencing each class is what makes
  its module load), and `provideRendererServices()` there hands the container the values it
  cannot build (device, context, material families). Tokens carry their service type
  (`Token<T>`), so a token/field type mismatch is a compile error; `resolve` throws rather
  than returning `undefined`; `@Inject` also records the declaration, so
  `validateDependencies()` reports a missing provider at wiring time instead of on whatever
  frame first touches the field. Resolution is lazy on purpose — `GeometryManager` and
  `GPUResourceCoordinator` inject each other. `@ResourceHost()` is a separate concern: it
  installs the storage helpers `@SmartResource`/`@ResourceFactory`/`@MonitorPerformance` call
  on their host, and registers nothing. The wiring table deliberately lives outside
  `decorators/index.ts` — every manager imports that barrel, so a barrel importing managers
  back is the cycle described under Domain Notes.
- Specialized managers under `webGPU/core/`: Buffer/BindGroup/Texture/Geometry/Material/
  MVPUniform/Time managers, `ResourceManager` (registry + metadata), `GPUResourceCoordinator`
  (cross-cutting cache/lifecycle), `AssetLoader` (static; glTF read by the asset service
  `assets/worker/` on the engine's worker pool — glb and clip parsing, KTX2 transcoding — so
  `@gltf-transform` stays off the main thread) vs `AssetRegistry` (CPU-side registry, deliberately
  separate from GPU resource creation).
- **One worker pool for the engine** (`packages/workers`: `WorkerPool` + `serve`): every
  worker serves every service, each loaded on first open. Shared work (`use`: the asset jobs)
  goes to the least busy unleased worker; a stateful service that answers every frame (the prop
  simulation, the reactions) `lease`s a worker for itself. The engine's service table is ecs's
  (`core/worker/engineWorkers.ts`: `ENGINE_SERVICES`), the entry and the pool the app's
  (web-client `game/engine.worker.ts`, `game/workers.ts`), which add the services of packages above
  ecs (reaction's `world/service.ts`); `Game` creates the pool, hands it to
  `AssetLoader.useWorkers` and `PooledPropBackend`, and disposes it. A new off-thread service is a
  factory row there, never another `?worker`. The 2D-era `WorkerPoolManager` is separate (dormant).
- **Pipelines are cached by a semantic key** (`generateSemanticPipelineKey`: renderPass,
  alphaMode, doubleSided, textures, primitive, vertexFormat, customShaderId) in
  `PipelineManager`; `PipelineFactory.createAutoPipeline(material, geometryData)` is the one used
  per frame. Renderables are grouped by semantic key, one pipeline per group.
- **Preload before first draw**: a missing pipeline built on the frame path
  (`createRenderPipeline`) stalls the frame that first draws with it. `WebGPURenderer.preload`
  (driven by `WebGPURenderSystem.preload`) resolves hidden draws' geometry, bindings and every
  pass's pipelines off the frame (`createRenderPipelineAsync`; pass-private pipelines through
  `core/pipeline/PipelineCache`) — the HGRP stage keeps a character hidden until it is done.
- **No render graph.** `WebGPURenderer.renderTick` encodes one fixed chain of passes, called in
  order in code (compute, the shadow maps, depth prepass, forward, then exposure, depth of field,
  bloom, tonemap, the anti-aliasing stages, sharpen and the blit that presents); the forward stretch is a single forward pass, encoded from
  sorted flat draw lists (opaque state-sorted, transparent back-to-front; async prepare, then
  fully synchronous encode). No grouping structure — state dedup comes from sort order.
- **Frame contract & identity keys (core design)**: every `RenderData` carries three required
  identity keys — `geometryId` (geometry data), `uniformKey` (draw instance / transform slot),
  `materialKey` (material) — and every GPU-resource cache is keyed by exactly one of them.
  Invariants and key formats: `docs/renderer-frame-contract.md` — read it before touching
  extract paths, the draw loop, or any cache keyed off `RenderData`.
- **Bind group convention** (WebGPURenderer): group 0 = time (always), 1 = per-object MVP
  (+ joint palette, morph targets and weights — the depth prepass and shadow pass bind it at 0),
  2/3/4 = material/texture/animation depending on material type (PMX: 2=material+textures,
  3=animation; regular: 2=textures, 3=material).
- **A material family brings only what is its own** (`MaterialFamily`, `core/materialFamily.ts`;
  its pipelines bind 0 time, 1 transforms, 2 the family's group, 3 the renderer's shading frame).
  Its forward stage gets the renderer's toolbox, `ForwardStageGlobals` (`getFrameBindGroup`,
  `pipelineLayout(group2, label)`, `colorFormat`, `depthStencilFormat`, `encodeItems`;
  `renderer/frame/stageGlobals.ts`, over `DrawBindings` / `encodeDrawItems` of
  `renderer/frame/encodeDrawItems.ts`), and an outline hull is `describeHullPipeline`
  (`core/pipeline/hullPipeline.ts`), never a family's own layout or encode loop. Its depth-only
  draws are `FamilyDepthHooks` (`inDepthPrepass`, `castsCharacterShadow`, optional `cutout` and
  `clip`; without a clip the passes splice `passes/depth_clip_types.wgsl` +
  `depth_clip_none.wgsl`); `particleShaderId`, `lights` and `createForwardStage` are optional
  too, and the 1x1 textures its unbound slots read are its `defaultTextures`. What a stylized
  shading takes of a light beyond the light itself is `LightData.shading` (`LightShading`,
  `@renderer/frame/types`), carried by ecs's `LightFamilyDataComponent` with each family's
  `FamilyLightData`; a family packs it through its light hooks.

### Shader (WGSL) system

Composition-based, not a preprocessor: a shader module = a source file + an `includes` list of
fragment paths, spliced by `ShaderCompiler` at runtime. The engine's WGSL lives under
`packages/renderer/src/webGPU/core/shaders/` (`core/`, `math/`, `lighting/`, `bindings/`
snake_case, `materials/` PascalCase, `passes/`, `compute/`); see `shaders/README.md`. A
material family keeps its own under the same key space (the HGRP family's:
`packages/hgrp/src/render/shaders/`; the wuwa family's: `packages/wuwa/src/render/shaders/`),
reached through `MaterialFamily.shaderFragment`.

**A shader's parameters are declared, not plumbed** (2026-09-03): a module's `runtimeParams`
table (a `ParamSchema`, `renderer/src/params/`; `create.ts`, typed per shader in
`shaders/types/material.ts`) is the single source for three derived things — the WGSL `struct ShaderParams` and its `@group(3) @binding(1)`
declaration that `ShaderCompiler` splices in, the CPU packer, and the buffer `MaterialBinder`
writes. A material overrides a subset through `material.shaderParams`; unset fields take the
declared default. Nothing per-shader is written by hand: declare the param, read
`shader_params.<name>` in WGSL. Binding 1 of the standard material group exists for every
regular material (a shader that declares nothing points at a shared empty buffer), and the
group's entries live in exactly one place, `core/standardMaterialLayout.ts`. The buffer is
rewritten once per materialKey per frame, so editing a material's params shows up on the next
frame — unlike `MaterialUniforms` (binding 0), which `MaterialManager` writes only when it
first creates the bind group. The same `ParamSchema` (2026-12-10) declares any parameter block a
user edits — field types incl. colour, range, enum and palette, defaults, ranges, label keys:
`params/layout.ts` derives a WGSL struct + packer from it (a module's further blocks are
`ShaderModule.paramStructs`, e.g. the procedural material's), and web-client's `ParamFields`
(`ui/workbench/ParamFields.tsx`) derives the controls. Blocks that never reach the GPU (weather, floor, leaf fall) use it too.
A new tunable = one schema row, no hand-written control.

**Adding a shader = one `.wgsl` file + one factory entry** (2026-09-02): `registry.ts` globs
`shaders/**/*.wgsl` (`import.meta.glob`, inlined as strings by the Vite `wgsl-loader` plugin;
keys are paths relative to `shaders/`, e.g. `lighting/scene_light.wgsl`; every package's glob —
the families', reaction's library — is made a tree of include paths by the same
`shaderFileTree`), and `create.ts` holds
one factory per fixed shader plus the `createShaderModules()` catalog `ShaderManager` registers
from. Ids the catalog does not list are **derived on demand** (`createDerivedShaderModule`).
**Nothing is compiled at startup**: `ShaderManager` compiles a module the first time a pipeline
or pass stage asks for it, with the defines the module itself declares — a shader no material
in the scene uses is never compiled. Materials select shaders via `material.customShaderId`,
which flows into the semantic pipeline key. Fragment lookups go through
`resolveShaderFragment` (the renderer's files first, then the families' files and generated
fragments), never the raw registry map.

**HGRP shaders are permutations, not files** (2026-09-02): an HGRP material's
`customShaderId` is `<variant base id>+<enabled static subsystems>`
(`hgrp_skin_shader+ramp+shadowLut+normal`), resolved from the preset once at load
(hgrp `render/material/permutation.ts`). Each static subsystem (`subsystems.ts`: `tier: 'static'`)
contributes its texture slots and one WGSL hook fragment (`render/shaders/lighting/hgrp/*.wgsl`)
only when enabled; when off, a **generated off-stub** with the same signature stands in, so
the shading core never branches on a gate and a disabled subsystem's texture is neither bound
nor declared. Generated fragments (`generated/*.wgsl`: uniform structs, per-permutation
`@group(2)` bindings, off-stubs) are produced by `render/material/wgsl.ts` from the
declaration tables in `packages/hgrp/src/render/material/` (one folder = descriptor,
subsystems, permutation, texture slots, field tables, layout/packer, WGSL codegen, GUI schema,
self-check), which also drive the CPU packer and the bind group layouts. Change the table,
never a derived copy; `hgrp_outline.wgsl` is the one hand-written group-2 layout left. Pass
shaders that shade through a material's bind group (depth pre-draw, brow-through)
carry the material's permutation suffix and get one pipeline per permutation in their stage
(hgrp `render/`). Numeric gates (`_Pantyhose`, `_EyeHighLight`) stay uniform
fields; the uniform struct itself is shared by every permutation of a variant.

### web-client

Wiring is fully explicit in `app/boot.ts` (`bootApp`): construct `Game`, `world.addSystem(...)`
each system, create camera/floor/coordinate entities, run the stage the entry hands it,
`game.initialize()`, `game.start()`. **Two page entries** call it: `index.html` → `main.ts`, the
development entry with every stage behind `?stage=`; `hgrp.html` → `hgrp.ts`, the published
HGRP-only page — one stage, no switch, no coordinate axes or orbit target marker (`bootApp`'s
`coordinate`/`targetIndicator`; the development entry's `hgrp` stage has no target marker
either; `cameraShortcuts` off leaves the digits and F/G/L/Home to the stage, as the factory does). `vite build` builds `index.html`; `vite build --mode hgrp`
builds `hgrp.html` alone. The canvas itself is created imperatively by `WebGPURenderSystem`. Keyboard
shortcuts are declared in one table, `ui/shortcuts.ts` (`?` lists them); `H` hides every overlay.

**The UI is up before the stage opens**: a character stage's function mounts its workbench and
returns, its asset set opening beside the renderer (`StageSetup.opened`), so nothing the workbench
renders may assume the set is open. `app/bootStatus.ts` holds what is still opening, and the shared
load cards (`ui/workbench/LoadProgress.tsx`: `BootCard`, `SetLoadCard`, `LoadCard`) show it. The
workbench is a lazy chunk the page preloads (`firstScreen.ts`, which also puts the splash's style
into the page): code the stages import never imports a component, or React's stylesheet is back in the
page's head, holding back the splash.

**The HGRP stage's whole UI is a React 19 workbench** (`ui/hgrp/`: top bar, roster, clip
transport, inspector drawer; in control mode the transport gives way to a state machine panel), built on `@radix-ui/themes` + `cmdk` with plain CSS files under
`ui/hgrp/styles/` — no Tailwind, no CSS-in-JS. The stage module (`stages/hgrp/*`) stays the
single source of truth; `ui/hgrp/store.ts` snapshots it for `useSyncExternalStore` and holds the
actions. Per-frame values (the playhead) have their own subscription and never enter the
structural snapshot, or every playing frame re-renders the whole tree. Popovers/dialogs come from
`@radix-ui/themes` (their portal content is wrapped in the theme), never the bare Radix
primitives. A stage that mounts its own UI returns `{ ownsUI: true }`, and `bootApp` then skips
the generic debug chrome (entity/spawn tabs, camera pane, key list). Feature list and design
notes: learnings `architecture.md` "HGRP React 工作台".

**The character stages (hgrp, wuwa) are drivable by URL** for pictures an agent can compare: one
shared vocabulary (`stages/request.ts` — characters, wardrobe, clip + paused time, body part /
camera preset / pose, floor drop, frozen shader clock, UI off), to which `stages/hgrp/sceneRequest.ts`
adds that stage's own (look, HDRI, light page, weather, ...). `stages/automation.ts` applies it,
sets `<html data-stage-ready="1">` once the requested picture is on screen and stable, and exposes
`window.stage.apply(request)` / `catalog()` / `capture()` for further frames without a reload
(`window.hgrp` and `data-hgrp-ready` are the same for the HGRP stage, with its extras).
`pnpm shot` (`scripts/shot.mjs`, `--help`) is the client: it takes a sheet of angles of a body part
from the running dev server, beside an asset swapped for a trial file or an earlier sheet. Use it
rather than a script of your own.

**Exports** (`capture/`, the workbench's Export tab): stills, video and recorded runs rendered
frame by frame. The renderer's `CapturePass` makes the picture (as it is, transparent, over a key
colour) and reads it back; encoders load on first use only.

**Every panel is React, on the workbench's stack** (user rule, 2026-12-18: tweakpane is gone and
not to come back): `@radix-ui/themes` + `cmdk` and the field components of
`ui/workbench/ControlFields.tsx`, for the development entry's debug chrome too.
**`main.ts` mounts no panel of a stage's** (user convention, 2026-09-03) — the global camera panel
(`ui/cameraPanel.tsx`) is the one exception; every other tab is registered by the stage that owns
its content, via `registerDebugTab({ id, label, render })` (`ui/debugPanel.tsx`). **No widgets exist
off screen**: only the visible tab's component is mounted, and only while the panel is open, so a
tab is mounted often — anything that must survive (dialled-in values, a baseline snapshot) lives in
module scope, never in component state. Fields that show values the engine moves behind them
re-render with `useFrameTick` (`ui/useFrameTick.ts`), which stops with the unmount; a tab never
holds a `requestAnimationFrame` of its own.

Vite specifics: inline `wgslLoader`/`gltfLoader` plugins inline `.wgsl`/`.gltf` as strings (also
registered for workers); Khronos sample models are never imported — `stages/gltf.ts` builds URLs
from `import.meta.env.VITE_GLTF_SAMPLES_BASE` (committed default in `web-client/.env`: the
commit-pinned jsDelivr CDN; local-submodule override via `/@fs` in `.env.development.local`);
COEP/COOP headers are set for SharedArrayBuffer/workers (dev server config; `public/_headers`
for Cloudflare Pages). The dev server speaks plain http by default (`http://localhost:5173`, a
secure context on localhost); `pnpm dev:https` (`DEV_HTTPS=1`) serves https. SharedArrayBuffer and WebGPU
need a secure context, so reaching the dev server from another device needs `pnpm dev:https` and a
*trusted* https certificate (Chrome withholds cross-origin
isolation from a clicked-through self-signed one): put a `tailscale cert` pair in the gitignored
`packages/web-client/.certs/` (`dev.crt` / `dev.key`, command in `vite.config.ts`) and open
`https://<machine>.<tailnet>.ts.net:5173`; without them the dev server falls back to a
self-signed cert that is only good for localhost. `pnpm preview` /
`pnpm preview:https` build the development entry and serve the build on port 4173 with the same
headers, certificate and loose asset sets (`looseAssets.ts`; the manifest plugins answer the preview
server too): what a phone is tested on, the dev server's unbundled modules being too many requests
for one.

**HGRP assets never enter the bundle.** The stage discovers its roster at runtime from an asset
manifest at `VITE_HGRP_MANIFEST` (the contract is the engine's asset manifest,
`@renderer/assets/set/manifest.ts`; the one table of published file kinds is hgrp's,
`@hgrp/assets/manifest.ts`; the wuwa set's manifest is the same contract, `stages/wuwa/manifest.ts`). In dev, `hgrpAssets.ts`'s plugin generates it per request from
the gitignored `assets/hgrp/`, so a newly converted character appears on reload. A deployment
publishes the set separately under content-hashed names and points the build at its hashed
manifest, so an unchanged asset keeps its URL and every cache of it across app builds; the
deploy tooling itself is machine-local (`deploy/`, git-excluded). How a published set's
packs are opened is the build's own choice in `web-client/src/app/buildPackSource.ts`: the built-in
reader for a build given the pack key (`VITE_HGRP_KEY`, `VITE_WUWA_KEY`), and with neither the set
is served as loose files (dev). A deployment's build may carry its own reader there, run by the
app worker pool's `packSource` service (`web-client/src/app/buildPackServices.ts`).

`docs/gltf-sample-assets.md` maps the Khronos sample library to renderer feature gaps (core-spec
gaps, extension tiers, hero-asset requirement checklists) — consult it when picking glTF test
models or extending glTF rendering.

## Work-in-Progress Map

Current state that is easy to misread as bugs or dead code — check here before "fixing":

- **The PMX stages are dormant.** `main.ts` defaults to the geometry stage and switches with
  `?stage=` (`gltfModel`, `hgrp`, `particles`, `factory`, `reaction`); the PMX/zzz stage branches and imports are commented out
  (intentional, commits `305753b`, `07028f8`). Touching PMX paths requires re-enabling a stage
  first.
- **Per-frame compute is `ComputePass`** (`webGPU/renderer/compute/`): one compute pass ahead of
  every render pass, running `ComputeStage`s in dependency order (bone cloth, `ClothStage`, which
  rewrites skin palettes after the CPU upload; `FactoryStage`, the factory simulation's
  authoritative tick, whose belt items it writes straight into an instance stream drawn
  indirectly; `FieldStage`, grid simulations another package supplies as a `FieldProgram`
  (`@renderer/frame/fields`: named f32 fields per cell in one storage buffer, kernels one thread
  per cell, a kernel never reading at another cell a field it writes, but for a program's `rearrange` kernels, which run ahead of a frame's writes over a copy of the state and so may move it between cells; jobs come in through
  ecs's `FieldSimulationComponent`), with read-back to the owner; `InstanceCullStage`, which culls every instance cull set — scenery's static
  instances, `records: { kind: 'culled' }` — per instance against the camera and the scene
  shadow's light into indirect draws). Only work whose result the GPU alone reads this frame goes
  there; IK stays on the CPU. Kernel tests are `*.gpu.test.ts` (`pnpm --filter @web-3d-phys-engine/renderer test:gpu`,
  headless Chromium on SwiftShader; run `pnpm exec playwright install chromium` once); ecs has
  the same runner (`test:gpu`) for kernels checked against a CPU reference the renderer may not
  import (the factory tick against `packages/factory`), and reaction for its own kernels. All take their config from
  `scripts/vitest-gpu.ts` (`gpuTestConfig`), and a kernel test drives the production stage
  through `HeadlessCompute` (`compute/HeadlessCompute.ts`: the renderer's `WebGPUContext` with
  no canvas, its services via `provideRendererServices` + `initializeRendererServices`, its
  `ComputePass`, one submission per `run`, read back with `BufferManager.readBuffer`) — never
  a test-local device, pipeline or bind group. The services live in the one DI container, so
  a test file holds one `HeadlessCompute`, and each case gives its jobs their own entity /
  asset ids (the stages keep GPU state by those keys). The old PMX morph compute path was removed.
- **2D-era code: the keep/delete decision is settled** (2026-08-31). Deleted, because a 3D
  counterpart supersedes them: `canvas2d/` + the ecs 2D `RenderSystem` (→ WebGPURenderSystem;
  canvas-element management survives in `renderer/src/base/CanvasLayer`), 2D `TransformSystem`
  (→ Transform3DSystem), 2D `InputSystem` (→ Input3DSystem; WeaponSystem now wants an
  `AimInputSource` capability under the 'InputSystem' name). **Everything dimension-independent
  stays permanently** and awaits in-place 2D→3D evolution: gameplay systems (AI, Chase, Weapon,
  Damage, Death, Pickup, Spawn, Collision, Border, Recycle, ForceField), `ecs/src/entities/`,
  the `core/worker` pool, and `renderer/src/rayTracing/` (CPU ray tracer; its `RayTracingLayer`
  is runtime-orphaned and needs `setWorld()` injection from a future driver). The dormant
  gameplay systems read `systems/viewport.ts#getScreenViewport()` where the 2D pipeline's
  viewport used to be.
- `InstanceManager` is an **empty class** and `renderBatches` is never populated — instancing
  lives elsewhere: `FrameData.instances` batches drawn by `InstanceStage` (renderer
  `instancing/`), their records uploaded or written by a compute stage (`InstanceRecords`). `RendererInitializationManager` documents a 4-phase init that
  `WebGPURenderer.init()` does not use (orphaned refactor). Several `IWebGPURenderer` methods
  `throw new Error('Method not implemented.')`.
- `README.md` is the outward summary; this file is the architecture source.
- Dependency rule: **each package declares exactly what it imports** (hoisting is off in
  `.npmrc`, so a phantom dependency fails to resolve instead of silently working). Root
  package.json holds tooling only. ecs/renderer deliberately hold no workspace dependency on
  each other. No peerDependencies — nothing here has host-singleton semantics.
- The ecs suites are green as of 2026-12-03: they load since the ecs systems stopped importing
  through the root barrels (2026-12-02; before that every file failed at import on
  `GPUShaderStage` / an undefined `ComponentPoolList` entry, both barrel-cycle effects), and the
  last four red assertions were stale tests (PerformanceSystem's priority / system type and a
  frame loop that never advanced the clock; the pool test read a circle's diameter as its
  radius). The renderer suite is green as of 2026-09-03 — the 12
  failing `decorators/tests/*` asserted the DI machinery that the same day's refactor removed
  (constructor interception, factory/singleton registration, child containers, service
  metadata), and were replaced by `decorators/__tests__/di.test.ts`.

## Code Conventions

- **TypeScript strict mode**; `noImplicitAny` is off — don't introduce new implicit `any`s anyway.
- **Path aliases**: always import cross-package via `@ecs/*` / `@renderer/*`; never deep-relative
  across package boundaries, never via `@web-3d-phys-engine/*` package names. **Inside a
  package, imports are relative** (user convention, 2026-09-02) — an alias inside its own
  package hides which module boundary a file sits on. Pre-existing intra-package alias
  imports are being converted as files are touched.
- **Native decorators only** (TC39 stage 3). Never turn `experimentalDecorators` back on; new
  renderer services follow the `@Injectable`/`@Inject` + `ServiceTokens` pattern.
  Vite 8's transformer (Oxc) does not lower them and neither browsers nor Node run them, so
  `scripts/vite-decorators.ts` (`lowerDecorators`, SWC) lowers them: web-client's vite config
  (app and worker builds) and every vitest config that loads decorated source include it.
- **Formatting**: oxfmt + oxlint (root scripts) — see `docs/toolchain.md` for what replaced
  ESLint/Prettier and how the rule set was chosen. Comments in **English**.
- **Never delete existing comments** when editing code (from `.cursorrules`), and do not break
  code unrelated to the task.
- **Drive-by fixes are welcome** (user convention, 2026-09-02): a lint/format autofix or a
  small obvious bug found in a file you were not sent to change may ride along in the same
  commit — say what you swept up. Do not revert such fixes to keep a diff "scoped".
- **Asset optimization is lossless only** (user rule, 2026-12-06: “我们只接受无损压缩和优化”),
  with two exceptions the user approved after a side-by-side look: GPU block compression of the
  color and normal maps (KTX2 UASTC, `texture-compress.mjs`) and the quantization of the model
  glbs' vertex attributes other than POSITION (`model-io.mjs`). Any other lossy step (RDO,
  position quantization, mesh simplification) is proposed with a comparison copy first, never
  shipped on its own.
- **Pooling discipline**: pooled classes implement `reset()`/`recreate()` and are registered in
  `pool/constants.ts` lists.
- **Derive, don't hardcode**: don't add a second copy of a list the module can supply
  (shader registry, ServiceTokens, priority constants are the single sources of truth).
- **Reuse over reimplementation**: promote shared logic into the owning manager/module instead of
  writing a second copy; one entry point rather than parallel near-duplicate methods.
- **Branches/commits**: conventional commits (`feat:`, `fix:`, `chore:`, ...). **Commit
  straight to `main` — do not open a feature branch on your own** (user convention,
  2026-09-02). Branches are for work the user explicitly asks to isolate, and are then
  named `feature/module-name`.
- **Abandoning committed work**: `git reset` to the last good commit and force-push — do not
  stack revert commits (user convention, 2026-08-31: “直接 reset 然后 push force，别反复
  patch”). Verify tree equality with the target commit before resetting.

## Engineering Principles

- **Read docs before implementing, update docs after changing implementation**: read the relevant
  design docs (`docs/`, `shaders/README.md`) before writing code; when you change the
  implementation, update the documents it affects.
- **Prefer good third-party libraries**: do not hand-roll a poor implementation when a
  high-quality library is available.
- **Hold a high implementation bar**: code with weak architectural design is never acceptable.
  Respect the existing module/system design (DI + managers in renderer, priority-ordered systems
  in ecs) when implementing within a given scope.
- **Architecture correctness precedes implementation correctness** (current early-stage stance,
  stated 2026-08-31): when a structurally correct change risks behavioral/visual regressions,
  take the change and fix regressions forward. Never bend a design or add compatibility layers
  to protect the current behavior of an early-stage implementation.
- **Correct me when I'm wrong**: always respect the truth. The user may be wrong, and you must
  not accept a wrong suggestion. If your view differs, check whether the user has made a mistake
  before agreeing.
- **Deleting legacy code — narrow definition of "2D-limited"**: it means *superseded by an
  existing 3D counterpart or meaningless in 3D*, NOT "currently written with 2D coordinates".
  Gameplay mechanisms (spawn/damage/pickup/AI), the worker pool, collision, and the CPU ray
  tracer are evolution bases — this repo's pattern is evolving 2D implementations to 3D in place
  (PhysicsComponent, Camera3D, LightSource3D all did). Batch deletions require the user's
  per-item approval. Upstream `vampire-survivor-like` holds same-or-newer copies of all inherited
  2D code (verified 2026-08-31), so approved deletions stay recoverable from there.

## Bug-Fixing Principle: No Patch Mindset (Root Cause First)

**Hard constraint**: When you hit a bug, first locate the **root cause** and fix it at the design
level. It is **forbidden** to suppress symptoms by stacking local patches / safety nets /
fallbacks / caches / special-case handling.

### Execution Rules

1. **Diagnose the root cause before writing code**: you must be able to answer "why does this bug
   happen" in a single sentence. "At some moment some variable held a wrong value" is a symptom,
   not a root cause — keep asking why until you reach "a design flaw in some abstraction / data
   flow / state machine".
2. **The fix must eliminate the root cause, not work around it**: a good fix **removes** the cause
   (a wrong fallback path / missing authoritative state / inconsistent semantics); a bad fix
   **stacks** new code (a memo / drift / retry / special check). If the fix makes the code more
   complex and adds more checks, first suspect that you haven't found the root cause.
3. **Typical signals of patch thinking — stop and re-examine when these appear**:
   - "If we remembered it last time…" (last-emitted memo)
   - "Add another fallback" (stacking a second layer on an existing fallback)
   - "Check Y before X" (special-case guard)
   - "Slowly drift to the correct value" (diluting a wrong state with time)
   - "Temporarily turn off / skip in this case" (feature-flag safety net)
   - "Retry N times" (don't know why it fails, so try our luck)
   - "Push the global knob until it looks right" (calibrating a parameter to cancel a defect —
     if a model, a spec or a reference says one thing and the running system shows another,
     suspect the implementation before you touch a parameter)
4. **The only scenario where a patch is allowed: a genuine edge case** — a confirmed
   uncontrollable external factor (a browser/driver bug, a known third-party library bug), where
   the cost of a root-cause fix vastly exceeds its impact. Then you must **state it explicitly**:
   mark it as an edge-case patch in the commit message / code comment, explain why it can't be
   properly cured, and leave a follow-up record (roadmap entry) for when it should be upgraded to
   a proper fix.

### How to Collaborate with the User

- **Report as you go during long tasks** (user, 2026-09-09: “遇到什么问题请说出来，别一直一声不吭”):
  when a step fails, a finding changes the plan, or a batch is going to take a while, say so in
  a short message at that moment — do not work silently for many tool calls and surface
  everything at the end.
- Before proposing a fix, **present the root-cause diagnosis first**, then explain how the fix
  eliminates it; let the user review "whether the diagnosis is right", not just "whether the code
  is right".
- If you notice your own fix is stacking patches, **stop and re-examine on your own** — don't
  wait for the user to point it out.
- If the user rejects a fix as a patch, **redo the root-cause diagnosis**; don't submit another
  patch from a different angle.

## Comment Style: No Session-Context Comments

**Write no comments by default.** Identifiers already explain *what*; only write a comment when
the *why* is not obvious — a hidden constraint, a counter-intuitive invariant, a workaround for
an external bug, a caution point in the flow.

Comments are written in **English**. This governs comments you *add*: when editing existing code,
do not delete comments that are already there.

**Forbidden**: anything only understandable within the current task/session —
"added to fix issue X", "currently / for now / temporarily", "revisit later", "keep consistent
with field X" (temporary consistency, not an invariant), "called by X / used by flow Y"
(belongs in git blame / PR description), or an abrupt standalone JSDoc on one field when no
sibling field has one.

**Allowed**: why the code must exist (eliminates a class of bug, maintains an invariant, external
protocol constraint); error-prone flow points ("call order can't be swapped, X depends on Y's
side effect"); citations of external specs/bugs (WebGPU spec clause, chromium crbug); an
explicitly-declared edge-case patch with a follow-up link.

Self-check: **"Half a year from now, will a newcomer reading this line understand it?"** If the
answer depends on knowing the history of this change, delete it.

## Git Commit Messages

**Write them in English — subject and body both**, whatever language the conversation was in.

**Keep them short**: a conventional-commit subject plus at most a few sentences of prose on what
changed and why. Root-cause analyses, benchmark numbers, design trade-offs go into this session's
kb workbook file (`_kb/workbook/YYYY-MM/YYYY-MM-DD-<topic>.md`), and the commit body points at it
(`See workbook YYYY-MM-DD-<topic>.`).
Body ≤ 5 lines of prose; no bullet lists, tables, code blocks, or logs.

Write the workbook entry first, then write the commit against it, so the analysis exists in
exactly one place.

The `Co-Authored-By:` trailer convention is unchanged.

## Where Conventions Live

Anything the user states as a convention, preference, or working agreement goes in a
**repo-tracked file** so it travels across machines:

- **`CLAUDE.md`** (this file) — how code is written and how work is delivered: commands,
  architecture, conventions, comment style, commit style, testing, workflow.
- **`docs/`** — tracked decision records (e.g. `docs/toolchain.md`). A durable technical
  conclusion belongs there, referenced from here.
- **`_kb/CLAUDE.md`** (the knowledge base, see Workflow below) — how the project's *documents*
  are organized: roadmap, tasks, workbook, learnings, design, TODO. Rules about documentation
  live there, rules about code and delivery live here.

**Never** record such a rule only in an agent's private memory store — it is machine-local and
invisible to other agents.

**Terminology (user convention, 2026-08-31)**: when the user says “文档” unqualified, it means
the `_kb/learnings/` notes — the internal documentation we read ourselves. `docs/` is the
outward-facing documentation. “写进文档 / 文档里有吗” targets learnings unless `docs/` is
named explicitly; keep learnings current with the code, with pointers into `docs/` where a
tracked record exists.

## Workflow: Knowledge Base (`_kb/`)

The project's working documents — roadmap, tasks, workbook, learnings, design docs, TODO —
live in the shared knowledge base repo `ai-knowledge-base`, in its `web-3d-phys-engine/`
folder, which this repo sees through the **local-only symlink `_kb/`** (ignored via
`.git/info/exclude`, never tracked). Nothing of it goes into this repo; delivery relies on
tracked code and `docs/`. The old `.claude-workbook/`, `.claude-learnings/` and `ROADMAP.md`
were migrated there on 2026-11-13 (file names kept; mapping in
`_kb/workbook/2026-11/2026-11-13-kb-migration.md`).

- **How documents are organized is defined in `_kb/CLAUDE.md`** — read it at the start of
  every session, after this file. It holds the task-folder layout (`tasks/NN-<code>/`), the
  roadmap/TODO tables and their archives, the workbook naming (`YYYY-MM-DD-<topic>.md`), the
  handoff template, the index rules, and the kb commit convention
  (`web-3d-phys-engine: <area>: <what changed>`).
- **If `_kb` is missing** (new machine, new worktree), run from the repo root:
  `bash /Users/yorshka/code/ai-knowledge-base/kb-link.sh web-3d-phys-engine`.
- **Session start**: this file → `_kb/CLAUDE.md` → `_kb/ROADMAP.md` → the focused task's
  `plan.md` / `roadmap.md` / latest handoff → `_kb/workbook/index.md` and
  `_kb/learnings/index.md`, opening only the relevant entries
  (`grep -rn "keyword" _kb/workbook/`).
- **Session end**: workbook entry (with a `Task: <code>` line), learnings deltas, roadmap/TODO
  status, `python3 ../_shared/scripts/kb-roadmap.py .` from the kb project folder, a handoff
  if the task is not finished, then commit the kb (agents may commit and push the kb; the
  code repo is pushed only when the user asks).
- **Capture learnings during exploration, not only at delivery**: any reusable fact uncovered
  while reading code — a caching/keying mechanism, a hidden coupling, a runtime ordering
  constraint, a third-party API surface — goes into the matching `_kb/learnings/` scope file
  in the same session. The learnings directory is an architecture map that fills in across
  sessions: the next investigation must start from notes instead of re-reading the same code.

## Domain Notes

Non-obvious specifics that are easy to get wrong:

- **`Transform3DSystem` is registered as a `'render'` system** (not logic) — it runs in
  `updateRender` after the logic tick. Moving it changes frame semantics.
- **A glTF skeleton is posed in three render systems**: `SkeletalAnimationSystem` (ANIMATION)
  plays the entity's animation graph (`AnimGraphComponent`, `@animation/graph/`: clip /
  blend1d / stateMachine, flattened into weighted clips and blended from the bind pose by
  `PoseAccumulator`) — every frame, playing or paused — then layers edit that local pose
  (`FacialSystem`, FACIAL), then
  `SkeletonPoseSystem` (SKELETON_POSE) composes world matrices and palettes; later slots
  read the result (and what the playing state plays, `AnimGraphComponent.current`, never the
  skeleton — `SkeletonComponent` holds the pose buffers and what blends them across frames, never what plays): the SKILLS group's visibility systems decide state from what the clips wrote
  (PARAMETER_VISIBILITY, SKILL_PARTS, PARAMETER_TOGGLE, CLIP_VISIBILITY, each its own slot), then `SocketSystem`
  (SOCKETS) carries an entity on a node of another
  entity's pose (`SocketComponent`: an HGRP weapon in a hand) by writing
  `Transform3DComponent.parentMatrix` — the frame that entity's own TRS is expressed in. A layer adds to the sampled pose, so the sampling stage must define
  the whole pose each frame — a node keeping last frame's value would accumulate the layer.
- **`world.getSystem(name, priority)`'s ordering check is advisory** — it warns on
  priority-order violations but still returns the system.
- **`updateLogic` gates on `canInvoke()` only; `updateRender` gates on
  `canInvoke() && shouldUpdate()`** — the two throttles (wall-clock gap vs frame counter) are
  independent.
- **`ObjectPool.return()` deliberately does not reset** — reset happens on `get()`. Its
  `initialSize` parameter is currently accepted but ignored (no prefill).
- **No manual chunk split (`codeSplitting` groups) between ecs and renderer.** The two packages import each other, so
  one chunk each makes a chunk cycle, and whichever evaluates first can run top-level code
  against the other's uninitialized bindings (seen as `Z is not a constructor`: renderer's
  module-scope `vec3.create()` before gl-matrix, placed in the ecs chunk, had initialized).
  Rollup's own chunking — one entry chunk plus the dynamic-import chunks — has no cycle.
  Code on the `hgrp.html` path imports from defining modules (`@ecs/components/...`), never the
  `@ecs`/`@renderer` root barrels: a barrel reaches every system, including the worker pool's
  `?worker` import, which Vite emits as a chunk before tree-shaking can drop it.
- `.wgsl` imports are inlined strings (wgsl-loader); `.gltf` imports are inlined **unless**
  imported with `?url` (sample models are `?url` + fetched at runtime).
- **Inside `renderer/webGPU/core`, import decorators from the specific module**
  (`decorators/inject`, `decorators/smartResource`, ...), **not the `decorators` barrel**, when
  the barrel imports your module: the barrel cycle leaves the decorator undefined at decoration
  time under Vite SSR (vitest), even though Rollup's chunk ordering hides it in the browser
  build. This is also why the service wiring table lives in `core/services.ts` and not in the
  barrel — putting it there would make every manager part of the cycle.
