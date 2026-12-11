# Engineering Discipline

Mandatory engineering principles for every agent and contributor working in this repository. These rules govern architecture, root-cause diagnosis, implementation, and subagent delegation alongside [CLAUDE.md](../CLAUDE.md).

## 0. True-Source-First & Architecture-Before-Dispatch (真源优先与先读架构)

1. **Read architecture and true sources first.** Before diagnosing a bug, designing a fix, or writing a subagent brief, read the owning module and its true sources: [CLAUDE.md](../CLAUDE.md), `docs/`, module design specs, shader/renderer contracts, and WebGPU/glTF specifications.
2. **State root causes with exact `file:line` evidence.** Frame every diagnosis as: *True source (`file:line`) vs Current implementation (`file:line`) -> Exact gap*. Never guess root causes from symptom shapes or allow subagents to invent fixes without true-source evidence.
3. **Verify subagent claims against the actual files.** Do not forward subagent claims blindly; spot-check referenced `file:line` locations and test outputs directly.

## 1. Global Optimal & General Solutions (全局最优与通解)

1. **Always take the known optimal, general solution.** Reject placeholders, "good enough for now" shortcuts, and per-asset, per-character, or per-material special cases.
2. **Challenge suboptimal approaches directly.** If a proposed change bends the architecture or introduces a local hack, stop and push back with the proper general design.

## 2. Zero Hardcoding (禁硬编码)

1. **No content-specific identifiers in generic engine code.** Character IDs (`chr_*`), asset filenames, game-specific shader variant names (e.g. `'VFXBaseV2'`), Unity shader property strings, and animator curve hashes must never live inside `@animation`, `@factory`, `@renderer`, or `@ecs`.
2. **New content equals new data, zero engine code.** Adding a character, weapon, scene, material, or effect must require zero TypeScript/WGSL edits in engine layers (only 1:1 ported mathematical algorithm constants belong in code).

## 3. Microkernel & Data-Driven Boundaries (微内核与分层边界)

1. **Enforce one-way dependency flow.** `web-client -> hgrp -> ecs -> renderer -> animation` (`factory` and `animation` import no workspace packages). Any `@hgrp` import or game-specific branch below `web-client`/`hgrp` is a layering violation.
2. **Plug in through explicit extension contracts.** Material families, render stages, overrides, and parameters extend the core engine via `MaterialFamily`, `RendererExtensions`, `ParamSchema`, and typed resources — never by casting opaque descriptors or switching on game-specific strings in generic systems.

## 4. Single Source of Truth & Explicitness (单一真源与显式表达)

1. **Declare every schema, layout, constant, and math/color transform once.** Do not duplicate uniform packing tables, WGSL struct layouts, sRGB/gamma conversions, or Euler/rotation helpers across files or packages.
2. **Make invariants explicit at compile/build time.** Prefer typed structs (e.g. explicit boolean/fields in WGSL structs) over packed sentinel floats, and prefer explicit build-time/contract checks over silent runtime fallback chains.

## 5. No Band-Aid Patches (禁补丁思维)

1. **Fix the upstream root cause.** Eliminate missing authoritative state, broken defaults, or mismatched contracts rather than stacking local memos, retries, special-case guards, or compensating global knob tweaks.
2. **Explicit edge-case exception only.** Only an uncontrollable external bug (browser/driver/third-party library defect) may receive a local workaround, and it must carry a clear English *why* comment explaining the external constraint.

## 6. Reuse Over Reinventing Wheels (复用优先禁手搓)

1. **Use existing workspace managers and installed dependencies.** Route texture resolution through `MaterialBinder`/`TextureManager`, geometry generation through `@renderer/geometry/*`, color/matrix/noise/PRNG operations through `gl-matrix`, `chroma-js`, `pure-rand`, `simplex-noise`, and `@animation/*` rather than reimplementing local copies.

## 7. Performance & Empty-State Zero Cost (性能与空态零成本)

1. **Zero redundant per-frame or per-vertex work.** Avoid recomputing the same camera matrices across consecutive ECS systems, running double morphing/skinning on the same vertex, or repeating identical texture samples per fragment.
2. **No silent fixed caps.** Size GPU buffers and pools dynamically (or cull/warn explicitly) instead of silently truncating beyond arbitrary limits.
3. **General optimizations only.** Performance improvements must work automatically as new passes, materials, or assets are added, never via asset-specific fast paths.

## 8. Verification Against Truth Values (可跑验证看真值)

1. **Every change must pass real checks before completion.** Run `pnpm typecheck`, `pnpm lint`, the relevant package Vitest suites (including `shaderCatalog` when touching HGRP materials/shaders), and `vite build` as applicable.
2. **Write regression tests asserting behavioral invariants.** Verify actual outputs (buffer values, simulation counts, WGSL compilation, matrix/UV invariants) rather than assuming correctness from a clean compile.

## Project Alignment Rules (与 CLAUDE.md 的协调)

1. **Comments:** Keep existing comments intact and write clear English *why* comments for non-obvious invariants, formulas, and constraints (no session-history chatter).
2. **Tests:** Keep and expand Vitest unit/GPU tests in the workspace; keep one-off scratch probe scripts outside the repository.
3. **Naming & formatting:** Follow existing repository conventions (`oxfmt` / `oxlint`, WGSL `snake_case`).
4. **Dormant evolution bases:** Preserve `CLAUDE.md`-documented dormant bases (2D gameplay systems, `WorkerPoolManager`, `renderer/src/rayTracing/` CPU ray tracer, dormant PMX stages) unless explicitly approved for removal; apply zero-retention cleanup only to 100%-dead/broken artifacts and new WIP.
5. **Git hygiene:** Do not commit or push rendering/shading changes until the user visually confirms them in the browser. Always stage files explicitly by name (never `git add -A` or `.`).

## Subagent Dispatch Contract (子代理派单契约)

Every subagent brief must specify:
1. **Mandatory reading:** Point the subagent to this file (`docs/engineering-discipline.md`), `CLAUDE.md`, and the exact spec / contract files for its task.
2. **Strict file ownership:** List the exact files/directories the subagent owns so parallel subagents have zero file overlap.
3. **Prohibited shortcuts:** Explicitly forbid hardcoding content IDs, leaking game/HGRP types into generic engine layers, duplicating existing helpers, deleting existing comments, or committing/pushing.
4. **Required report & verification:** Require `file:line` citations for both specifications and modified code, plus exact commands run and observed results (`typecheck`, `lint`, `vitest`, `vite build`, etc.).
