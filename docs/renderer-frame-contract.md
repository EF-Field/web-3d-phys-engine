# Renderer Frame Contract: Identity Keys & Draw Ordering

Core design of the ecs → renderer frame interface (`@renderer/frame/types` `RenderData`),
established 2026-08-31. Read this before touching the extract paths in `WebGPURenderSystem`,
the draw loop in `WebGPURenderer`, or any GPU-resource cache keyed off `RenderData`.

## The identity-key trio

Every `RenderData` carries three **required** identity keys. Each names one independent
dimension of render state; every GPU-resource cache is keyed by exactly one of them. They are
deliberately separate — the original design used `geometryId` for everything, which both
corrupted multi-mesh models (shared geometry cache entries) and blocked per-node transforms
(shared MVP buffers).

| Key | Identifies | Sharing rule | Keys these caches |
| --- | --- | --- | --- |
| `geometryId` | Geometry **data** | Same vertex/index data ⇒ same key, across entities and node instances | `GeometryManager.drawGeometry` (vertex/index `GPUBuffer`s) |
| `uniformKey` | **Draw instance** (transform slot) | Unique per world matrix per frame; renderables with *identical* matrices may share it | `MVPUniformManager` MVP uniform buffer + bind group |
| `materialKey` | **Material** | Same source material ⇒ same key (glTF materials are document-level, shared across primitives) | Material uniform buffers, texture/material bind groups |

A fourth key, `skinKey`, is **optional** and follows the same rule: it identifies the *skin
instance* (one posed skeleton) and keys the joint-palette storage buffer in
`MVPUniformManager`, so every primitive of a skinned character shares one upload per frame.
It is set together with `boneMatrices`; a renderable without it binds the shared
single-identity palette, which makes the default vertex attributes (joint 0, weight 1) skin to
a no-op. Because the palette lives in the MVP bind group, that group's cache key is
`uniformKey|skinKey`, not `uniformKey` alone.

Morph targets (glTF 2.0 §3.7.2.2) add no key. The deltas are geometry data — a storage buffer
on the `geometryId`'s `GeometryCacheItem` (`morphBuffer`) — and the weights belong to the
mesh instance, so they ride on `RenderData.morphWeights` and are uploaded per `uniformKey` at
most once per frame. Both sit in the MVP bind group (bindings 2 and 3; a geometry without
targets binds a zero-target header). That makes a morphed primitive's group depend on its
geometry too: the cache key is `uniformKey|geometryId|skinKey` for it, and a pass rebinds
group 1 when `mvpBindingKey(renderable, geometry)` changes — never on `uniformKey` alone,
which would carry one primitive's targets over to the next primitive of the same instance.

Key formats by extract path (`WebGPURenderSystem`):

- glTF: `geometryId = gltf_{assetId}_m{mesh}_p{prim}`, `uniformKey = gltf_{entityId}_i{instance}`,
  `materialKey = gltf_{assetId}_mat_{index}` (stamped on `GLTFMaterial` by the loader, which
  dedupes document materials; a primitive without a material falls back to the entity's
  component material under `gltf_mat_fallback_{entityId}`).
- HGRP (glTF carrier, materials joined from a character preset by glb material name):
  geometry/uniform keys as glTF; `materialKey = hgrp_{character}_{materialName}` (stamped on
  `HGRPMaterialDescriptor` by the loader's material resolver).
- mesh: `geometryId` per entity (geometry params may differ per entity),
  `uniformKey = mesh_{entityId}`, `materialKey = bindGroupId || uniformBufferId || mesh_mat_{entityId}`.
  A procedural mesh whose shape changes keeps its `geometryId` and hands a new `geometryData`
  object (`Mesh3DComponent.setMesh`): `GeometryManager.drawGeometry` sees the data object
  replaced, retires the geometry built from the old one (a frame still drawing it keeps it
  valid) and builds one from the new. So every other draw must hand the *same* object for an
  unchanged geometry each frame — a fresh object per frame would rebuild it every frame.
- PMX: `geometryId` per entity+material, `uniformKey = pmx_{entityId}` (all material draws of an
  entity share one matrix), `materialKey = pmx_{assetId}_mat_{index}`.
- Skinned glTF/HGRP: `skinKey = gltf_{entityId}_s{skinIndex}` (PMX drives its bones through its
  own group-3 animation bind group and sets no `skinKey`).

## Ownership: which root releases what a key keys

Two more `RenderData` fields say who owns the resources a draw keys: `entityId` (the drawing
entity, negative for a preload's stand-in draws) and the optional `assetId` (the registered model
the draw comes from; absent for a procedural mesh and for a draw derived by an entity VFX, whose
material is that entity's alone). Ownership is declared once, where a resource is created:
`webGPU/core/drawOwnership.ts` turns a draw's key into an owned key, and the cache creates the
resource under the id `scoped(ownedKey, part)`, which the renderer's `ResourceGraph`
(`core/resourceGraph.ts`) records as held by the key and the key as held by its owner root:

| Key | Owned by |
| --- | --- |
| `uniformKey`, `skinKey` (`instanceKey`) | `entity:<entityId>` (a preload draw: `asset:<assetId>`) |
| `geometryId`, `materialKey` (`dataKey`) | `asset:<assetId>` (no asset: `entity:<entityId>`) |
| particle `batchKey` (`batchKey`) | `entity:<ParticleBatch.entityId>` |

A bind group also needs every buffer and texture in its entries. Releasing a root — an entity
leaving the world (`renderer.releaseEntity`), a model evicted from the `AssetRegistry` — releases
the keys only it held and everything under them, destroyed at the next point where no frame or
preload is encoding. A key with no owner (particle materials and shapes, shared by the effect
library) is never released, and resources created under `persistent(id)` (layouts, samplers,
default textures) live as long as the renderer. Every creating call names one of the two:
a cache method takes a typed `ResourceId`, never a bare string. Design and the full release
chain: the knowledge base's `design/engine-architecture/resource-lifetime.md`.

## Particle batches (`FrameData.particles`)

A particle system's live particles reach the renderer as one `ParticleBatch` (written each
frame by whatever simulates them, gathered from `ParticleRenderComponent`s), not as
`RenderData`: one batch is one instanced draw. Its identity keys follow the same rule — each
cache is keyed by exactly one of them:

| Key | Identifies | Keys these caches |
| --- | --- | --- |
| `batchKey` | The batch (one effect instance × one system) | `ParticleBufferManager` instance vertex buffer (grown geometrically, rewritten per frame) and the batch-uniform buffer + group-1 bind group |
| `materialKey` | The material, as for `RenderData` | The same material bind groups (`MaterialBinder`), shared with meshes of that key |
| `meshGeometryId` | The particle mesh's data (mesh mode) | `GeometryManager` buffers, created from `meshGeometry`; billboard modes share one unit quad |

`batchKey` must be unique per frame (the instance and uniform writes are last-write-wins, as
for `uniformKey`). Instances are world space: group 1 binding 0 is a single per-frame camera
slot with an identity model (`MVPUniformManager.updateWorldSpaceUniforms`), binding 4 the batch
uniforms (`core/particle_instance.wgsl` `ParticleBatchUniforms`). The instance record layout is
`PARTICLE_INSTANCE`; the vertex buffer layout is derived from it
(`pipeline/vertexLayouts.ts`), and a test pins it to the WGSL locations.

**Ordering.** Every batch joins the `transparent` list (an HGRP material with `enabled: false`
or a batch with `count` 0 joins nothing). The list's comparator reads meshes and batches alike,
as Unity orders its transparent queue: `renderOrder` / `sortingOrder` (the same key), then
`sortPriority` (`_TransparentSortPriority`, the render-queue offset; 0 for regular materials),
then view distance back to front — for a batch, the distance of its `center` **plus**
`sortingFudge`. Unity applies the fudge as a bias on the sorting distance rather than as a
separate key, so a negative fudge draws a system later, over what it overlaps.

**Drawing.** The transparent walk hands a batch to `renderer/particles/ParticleStage`: the
material groups (2/3, by family as for meshes) go through the walk's state cache, the stage
binds its pipeline, group 1, the shape (buffer 0 + index) and the instances (buffer 1). Particle
pipelines are cached by `particlePipelineKey` (shader id, shape vertex format, blend, cull,
depth compare — derived from the material through the mesh key derivation); they test the
scene depth and never write it. The render mode and alignment are uniforms, not pipeline state.
A batch's `vertexStreams` (the renderer's Unity stream list) decide what an HGRP effect
shader's TEXCOORD0/1 carry, so for an HGRP material they are part of the shader id
(hgrp `render/material/particle.ts` `hgrpParticleShaderId`); the regular-family particle shader reads
the instance record directly and ignores them.

## Scenery lighting (`FrameData.instances`, `FrameData.scene.lights`)

A glTF-material batch is lit by the scene's key light and baked environment, or, when it carries
`surroundings`, by a room's own reflection probe and irradiance in place of both. Point and spot
lights flagged `LightData.lightsScenery` are added either way. They sit in the one punctual light
buffer after the material families' (`renderer/sceneLights.ts`): a light that does both is in it
twice, since a family scales its copy. The counts are `SceneLighting.env_params.w` (families') and
`frame_params.w` (scenery's). Where the key light does not reach — in `surroundings`, or under the
scene's own shadow — the characters shadow the light that is there instead, softly and along the key
light's direction (`sceneSettings.sceneShadow.fillStrength`). A batch with an `irradiance` takes its
indirect light from that volume of baked probes where they reach: the volume says how the light is
spread over the set, `ambientIntensity` how bright it is (`lighting/irradiance_volume.wgsl`). A batch whose glTF material has `alphaMode: 'blend'` is drawn after
the solid ones, writes no depth and casts no shadow (`isBlended`, `frame/DrawListBuilder.ts`).

## Visibility is an entry condition, not a draw-list filter

`MeshRenderComponent.visible` is read once, in `extractEntityRenderData`, before any mesh
kind is dispatched — the one point every extract path passes through. A hidden entity
contributes no `RenderData` at all, so none of the caches above is ever asked for its
geometry, textures or pipeline: because GPU resources are created lazily at first draw,
hiding an entity is also what keeps its resources from existing. Filtering later (in the
draw list, or per primitive) would create them and then skip the draw.

## The two invariants that force this design

1. **`@SmartResource(cache: true)` caches by its first argument (the label) alone** — later
   arguments never enter the key. A cache hit returns the previously created resource even if
   the data differs. Therefore: a label must be unique iff the underlying data is unique.
2. **Every `queue.writeBuffer` issued while encoding lands before the frame's submit.** Two
   draws sharing one uniform buffer but writing different values is last-write-wins for *both*
   draws. Therefore: a uniform slot must be unique per distinct matrix set per frame — and
   conversely, equal `uniformKey` guarantees equal matrices, so redundant writes/binds are
   skipped safely. `MVPUniformManager` uploads a `uniformKey`'s MVP data, a `skinKey`'s palette
   and a mesh instance's morph weights once per frame (`globalUniforms.frameCount`), whichever
   pass or stage binds them first; every pass shades with the frame's one camera, so a pass
   that needs another camera binds its own camera group (the character shadow's light camera)
   rather than rewriting a draw's MVP.

## Draw ordering: sorted flat lists, no grouping

`WebGPURenderer` encodes from flat, ordered draw lists (no grouping structure; groups exist
only as runs of equal keys in the sorted order — future GPU instancing consumes exactly those
runs). Ordering is the first-class contract because transparency and `renderOrder` require a
*global* order, which any state-axis grouping structurally breaks.

```
build:   partition by the material's route — a registered material family's route
         (MaterialFamily.route: main walk, stencil reference, opaque rank, the family stage's
         lists), otherwise by alphaMode — blend → transparent, opaque/mask → opaque
stages:  a family's stage lists, state-cost sorted, drawn by its forward stage
         (MaterialFamily.createForwardStage) at the forward pass's three anchors: beforeOpaque,
         afterOpaque (opaque depth complete, after the instance batches), afterTransparent
opaque:  sort by renderOrder → the family's opaque rank (HGRP: the stencil group (eye stamps → body stamps → hair yields; the
         prepass order that matches the reference look, so a brow shows through the hair but not through the face))
         → pipelineKey (semantic cache key) → materialKey → geometryId
transp.: sort by renderOrder → sortPriority → view-space depth, back to front (correctness over
         state dedup); the overlay-shadow shells multiply here, gated on the stencil the
         opaque walk left; particle batches sort in alongside (sortingOrder as renderOrder,
         sortingFudge added to the depth — see Particle batches)
frame:   one at a time — WebGPURenderer.render() refuses a frame while the last has not
         submitted (frameInFlight), and WebGPURenderSystem skips such a tick, handing the time
         it skipped to the next frame. Every pass writes per-frame state and the shared uniform
         buffers between its prepare and the submit, so two frames in flight would draw with
         each other's matrices
prepare: async — resolve pipelines (once per pipelineKey), geometry, material bind groups
         (once per materialKey per frame, onto the frame's draws: DrawItem.bindGroup, a pass's
         own draw list), PMX animation buffers (once per asset per frame); encode binds only
         what its frame's prepare resolved and throws on a draw without it
preload: the same resolution ahead of the frame that first draws (WebGPURenderer.preload,
         WebGPURenderSystem.preload): renderables that need not be visible, particle batches
         that have not emitted, and every pipeline of every pass compiled with
         createRenderPipelineAsync (RenderPipelineCache / PipelineCompile 'async') into the
         caches the frame path reads — so a new draw does not stall the frames presenting
         while its pipelines compile. Touches no per-frame state.
encode:  fully synchronous state-cached walk over opaque then transparent, one pass encoder;
         a bind is re-issued only when its identity key changes; drawIndexed per item
distort: family materials whose route (MaterialFamily.route) walks 'distortion',
         'afterDistortion' or 'late' — meshes and particle batches alike — leave the transparent
         list for lists of their own, sorted the same way. When the distortion list is
         non-empty, the scene color is copied once (sceneColor → sceneColorCopy, group 3
         binding 9/10) and a second pass (load/store) draws the distortion list, then the
         afterDistortion list; the late list is always the last one encoded
```

Bind-slot semantics by material family (group 0 = time, group 1 = MVP, always):
regular = group 2 textures + group 3 material; glTF = group 2 PBR material+textures;
HGRP = group 2 material+textures+shared samplers (uniform fields and texture slots declared
once in the hgrp package's `render/material/`, which also derives the byte layout, binding numbers and the generated
WGSL fragments that PipelineManager, MaterialBinder and the shaders all consume);
PMX = group 2 material + group 3 animation.

Known deferred items: alpha MASK shader discard is unverified; PMX animation buffers are keyed
per asset (two entities sharing one PMX asset would fight); uniforms are rewritten every frame
(no dirty tracking).

## Module structure (who owns what)

- `webGPU/renderer/frame/DrawListBuilder.ts` — pure data step: builds, partitions, and sorts
  the frame's `DrawItem` lists. No GPU access, no DI; unit-testable in isolation.
- `webGPU/renderer/passes/ForwardPass.ts` — the forward shading pass (geometry and lighting
  computed in one pass writing to the HDR scene-color target + depth, as opposed to a
  deferred G-buffer chain). A render pass is the unit that resolves and draws its own draw
  lists into an encoder, so it owns all three steps: attachment descriptors, the async prepare
  phase, and the synchronous encode walk. The walk is deliberately NOT a separate "executor"
  object — machinery is extracted for sharing only when another draw-list pass (shadow /
  depth-prepass / outline) actually needs it. PMX-specific resolution (per-material geometry,
  animation buffers) lives as pass privates under the same rule. Passes are renderer-private
  objects wired by constructor, not DI services; attachment views are injected as closures
  (the swapchain texture changes per frame, depth on resize).
- `webGPU/renderer/passes/DepthPrepass.ts` — depth-only prepass of the HGRP character into a
  sampleable depth texture (format authority `WebGPUContext.getPrepassDepthFormat`), bound to
  every HGRP pipeline as group 3 (per-frame globals) and read by the screen-space depth rim.
  The forward pass still writes its own depth attachment. The HGRP character's opaque and
  alpha-tested draws are Equal-tested against that attachment, not against this prepass: the
  family's `HGRPDepthPrepassStage` draws them depth-only into it ahead of the opaque walk, with
  the material's own vertex stage and discards, and their main draws test Equal and write no
  depth, so one surface per pixel is shaded. `HGRPRenderSettings.depthPrepass` switches it, but
  for the opaque fur (hgrp `render/material` `hgrpFurPrepass`), whose strand cut runs only there.
- `webGPU/renderer/passes/DepthOfFieldPass.ts` — blurs the HDR scene color in place off the
  camera's focus (`CameraData.focus`), between the forward pass and the bloom: half-resolution
  prefilter and gather, behind and in front of the focus apart, composited at full resolution.
  Without a focus it encodes nothing.
- `webGPU/renderer/passes/ScreenCoverPass.ts` — the fade and the bars of `SceneData.cover` over
  the presented picture, display-referred, after every stage that works on it. Without a cover
  it encodes nothing.
- `webGPU/renderer/passes/BloomPass.ts` — the bloom chain (URP's, with a character
  prefilter branch) over the scene-color target in linear light: Karis-weighted threshold
  prefilter into a half-resolution rgba16float chain, separable Gaussian halving per level,
  scatter-blended upsample; the character pixels are read off the forward pass's stencil
  aspect (the HGRP stencil groups). Mip 0 of the up chain is what the tonemap composites.
- `webGPU/renderer/passes/TonemapPass.ts` — composites bloom onto the HDR scene color
  (rgba16float, format authority `WebGPUContext.getSceneColorFormat`), applies exposure ×
  ACES and a manual sRGB encode, writing an encoded-LDR rgba8unorm texture for FXAA. A fixed
  post-process pass with exactly one pipeline, so it builds its shader module and pipeline
  directly instead of going through the material-pipeline machinery (ShaderManager
  registration and semantic pipeline keys are material-shader concerns). Material pipelines
  consequently declare the scene-color format as their color target, not the swapchain
  format. Carries no debug code (see DebugViewPass).
- `webGPU/renderer/passes/DebugViewPass.ts` — the frame's debug views, as their own pass at
  the end of the frame: presents one of the intermediate textures (raw material-view output,
  a bloom chain level, the exposed-luminance heat map with the bloom-threshold contour, the
  stencil groups, the diff against a held frame) straight to the swapchain in place of the
  anti-aliasing stages. **Rule**: production passes and shaders carry no debug branches — a
  debug view is either a separate generated material permutation (the slot view, whose raw
  output this pass presents) or a mode of this pass reading textures the frame already
  produced. It runs only while a view is selected, and the renderer then runs only the passes
  whose output it shows.
- `webGPU/renderer/passes/TAAPass.ts` — temporal anti-aliasing over the encoded LDR output:
  reprojects its ping-pong history through the forward depth buffer with the unjittered
  view-projection matrices, clamps it to the current 3x3 neighbourhood (no velocity buffer
  yet) and blends by `taaSettings.blend`; exports `taaJitterPixels` (Halton 2,3).
- `webGPU/renderer/passes/BlitPass.ts` — presents an LDR texture when no swapchain-writing
  stage closes the chain.
- `webGPU/renderer/passes/FXAAPass.ts` — final anti-aliasing over the encoded LDR output,
  written to the swapchain's plain view (values are already sRGB-encoded; a second encode
  would wash the image).
- `webGPU/renderer/particles/ParticleStage.ts` — the particle draw stage of the forward
  pass's transparent walk (see Particle batches above); its GPU buffers live in the
  `ParticleBufferManager` service, its pipeline state in `core/pipeline/particlePipeline.ts`.
- `webGPU/core/MaterialBinder.ts` — `@Injectable` DI service resolving material-tier bind
  groups by `materialKey` (regular + glTF + HGRP families; PMX material bind groups come
  pre-built from `PMXMaterialProcessor`). The HGRP material bind group's cache id is
  `materialKey@customShaderId`: the group holds the slots of the material's shader
  permutation, which the calibration GUI can re-resolve at run time; the material uniform
  buffer stays keyed by `materialKey` alone (one struct per variant, shared by every
  permutation and by the outline pass).
- `WebGPURenderer` — device/context lifecycle, manager construction, frame loop
  (`beginFrame`/`renderTick`/`endFrame`), and pass sequencing: the dormant PMX morph compute
  pass (commented out), then `DepthPrepass → ForwardPass(HDR) → [DepthOfFieldPass] → BloomPass →
  TonemapPass(LDR) → [TAAPass(history)] → FXAAPass(swapchain) | BlitPass(swapchain) →
  [ScreenCoverPass(swapchain)]` — the anti-aliasing tail
  follows `sceneSettings.antiAliasing`; with TAA on, `MVPUniformManager.setProjectionJitter`
  offsets every draw's projection by the frame's sub-pixel jitter before any geometry pass.
  While `sceneSettings.debugView` selects a view, `DebugViewPass(swapchain)` replaces the
  anti-aliasing tail (jitter off, TAA history dropped) and only the passes it reads run.
  Future passes join as sibling objects under `passes/` in this schedule.
