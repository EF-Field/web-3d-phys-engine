import { entityTimeScale } from '../combat/TimeDilationSystem';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import {
  ENTITY_ROOT_HELPER,
  EntityRenderVfxComponent,
  stopRendererVfx,
} from '../../components/rendering/EntityRenderVfxComponent';
import { ParticleEffectComponent } from '../../components/rendering/ParticleEffectComponent';
import { ParticleRenderComponent } from '../../components/rendering/ParticleRenderComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { SocketComponent } from '../../components/rendering/SocketComponent';
import { VisibilityParentComponent } from '../../components/rendering/VisibilityParentComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { sceneSettings } from '@renderer/webGPU/renderer/sceneSettings';
import { mat4, type ReadonlyQuat, type ReadonlyVec3, vec3 } from 'gl-matrix';
import { resolveGLTFModel } from '../animation/skeletonModel';
import { type ActiveCameraLens, readActiveCameraFrame } from './cameraFrame';
import { freeClockTime } from './freeClock';
import { HostEmitterPoses } from './particles/hostEmitterPoses';
import { ParticleEffectSimulation } from './particles/ParticleEffectSimulation';

interface NodePathIndex {
  paths: string[];
  parents: Int32Array;
  byPath: Map<string, number>;
  byPathLower: Map<string, number>;
  byName: Map<string, number>;
  byNameLower: Map<string, number>;
}

const modelPathCache = new WeakMap<GLTFModel, NodePathIndex>();

function getModelPathIndex(model: GLTFModel): NodePathIndex | undefined {
  const nodes = model.nodes;
  if (!nodes || nodes.length === 0) return undefined;
  let cached = modelPathCache.get(model);
  if (cached) return cached;
  const n = nodes.length;
  const parents = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    for (const child of nodes[i].children ?? []) parents[child] = i;
  }
  const paths = new Array<string>(n);
  const byPath = new Map<string, number>();
  const byPathLower = new Map<string, number>();
  const byName = new Map<string, number>();
  const byNameLower = new Map<string, number>();

  const buildPath = (idx: number, depth = 0): string => {
    if (paths[idx] !== undefined) return paths[idx];
    const name = nodes[idx].name ?? '';
    const parent = parents[idx];
    const p =
      parent >= 0 && depth < n ? `${buildPath(parent, depth + 1)}/${name}` : name;
    paths[idx] = p;
    return p;
  };
  for (let i = 0; i < n; i++) {
    const p = buildPath(i);
    const name = nodes[i].name ?? '';
    if (!byPath.has(p)) byPath.set(p, i);
    const pl = p.toLowerCase();
    if (!byPathLower.has(pl)) byPathLower.set(pl, i);
    if (name && !byName.has(name)) byName.set(name, i);
    const nl = name.toLowerCase();
    if (nl && !byNameLower.has(nl)) byNameLower.set(nl, i);
  }
  cached = { paths, parents, byPath, byPathLower, byName, byNameLower };
  modelPathCache.set(model, cached);
  return cached;
}

function findNodeIndexByPath(index: NodePathIndex, targetPath: string): number {
  const clean = targetPath.replace(/^\/+/, '');
  if (!clean) return -1;
  const exact = index.byPath.get(clean) ?? index.byPathLower.get(clean.toLowerCase());
  if (exact !== undefined) return exact;
  const lower = clean.toLowerCase();
  const suffix = `/${lower}`;
  for (let i = 0; i < index.paths.length; i++) {
    const p = index.paths[i].toLowerCase();
    if (p === lower || p.endsWith(suffix)) return i;
  }
  const leaf = clean.split('/').pop() ?? clean;
  return index.byName.get(leaf) ?? index.byNameLower.get(leaf.toLowerCase()) ?? -1;
}

function composeModelNodeMatrix(
  model: GLTFModel,
  index: NodePathIndex,
  nodeIdx: number,
  out: mat4,
  scratch: mat4,
): void {
  const nodes = model.nodes!;
  const chain: number[] = [];
  for (let cur = nodeIdx, guard = 0; cur >= 0 && guard < nodes.length; guard++) {
    chain.push(cur);
    cur = index.parents[cur];
  }
  mat4.identity(out);
  for (let k = chain.length - 1; k >= 0; k--) {
    const node = nodes[chain[k]];
    mat4.fromRotationTranslationScale(
      scratch,
      node.rotation as ReadonlyQuat,
      node.translation as ReadonlyVec3,
      node.scale as ReadonlyVec3,
    );
    mat4.multiply(out, out, scratch);
  }
}

/**
 * Simulates every particle effect and hands its batches to the renderer. Runs after the pose
 * (SkeletonPoseSystem) and the sockets (SocketSystem) have placed the frame's transforms, so a
 * socketed effect emits from where its node is drawn, and before WebGPURenderSystem gathers
 * the ParticleRenderComponent batches.
 */
export class ParticleSimulationSystem extends System {
  private readonly camera = vec3.create();
  private readonly viewScratch = mat4.create();
  private readonly cameraWorld = mat4.create();
  private readonly identity = mat4.create();
  private readonly cameraLens: ActiveCameraLens = {
    fovRad: Math.PI / 4,
    aspect: 16 / 9,
    near: 0.1,
    far: 1000,
    forward: [0, 0, -1],
  };
  private readonly root = mat4.create();
  private readonly emitterHostWorld = mat4.create();
  private readonly followHostWorld = mat4.create();
  private readonly followLocalScratch = mat4.create();
  private readonly followNodeScratch = mat4.create();
  private readonly playNodeScratch = mat4.create();
  private readonly poses = new HostEmitterPoses();

  constructor() {
    super('ParticleSimulationSystem', SystemPriorities.PARTICLES, 'render');
  }

  update(deltaTime: number): void {
    const effects = this.world.getEntitiesWithComponents([
      ParticleEffectComponent,
      ParticleRenderComponent,
    ]);
    if (effects.length === 0) return;
    const hasCamera = readActiveCameraFrame(
      this.world,
      this.camera,
      this.viewScratch,
      this.cameraWorld,
      this.cameraLens,
    );
    const cameraPos = hasCamera ? this.camera : undefined;
    const cameraWorld = hasCamera ? this.cameraWorld : undefined;
    const cameraLens = hasCamera ? this.cameraLens : undefined;
    const done: Entity[] = [];

    for (const entity of effects) {
      const fx = entity.getComponent<ParticleEffectComponent>(
        ParticleEffectComponent.componentName,
      );
      const render = entity.getComponent<ParticleRenderComponent>(
        ParticleRenderComponent.componentName,
      );
      if (!fx.simulation) {
        fx.simulation = new ParticleEffectSimulation(
          fx.effect,
          fx.resources,
          entity.id,
          entity.numericId,
        );
      }
      render.batches = fx.simulation.batches;

      let target: number;
      if (fx.clock.kind === 'free') {
        const step = deltaTime * entityTimeScale(this.world, entity);
        fx.elapsed = freeClockTime(fx.clock.paused, fx.elapsed, step);
        target = fx.elapsed;
      } else {
        const host = this.world.getEntityById(fx.clock.host);
        const playing = host?.tryGetComponent(AnimGraphComponent)?.current;
        // Without its host's play the effect holds where it is
        target = playing ? playing.elapsed - fx.startTime : fx.simulation.time;
      }

      const root =
        entity.tryGetComponent(Transform3DComponent)?.getWorldMatrix(this.root) ?? this.identity;
      fx.simulation.setCameraWorld(cameraWorld, cameraLens);
      fx.simulation.setFollowBoneTargets(
        this.resolveFollowBoneTargets(entity, fx, cameraWorld),
      );
      fx.simulation.advance(
        target,
        root,
        fx.stopEmittingAt,
        this.emitterPoses(fx),
        sceneSettings.worldUnitsPerMetre,
      );
      this.syncPlayVfxAssets(entity, fx);
      fx.simulation.write(cameraPos, this.unitOf(entity));
      fx.finished = fx.simulation.finished(fx.stopEmittingAt);
      if (fx.finished && fx.removeWhenFinished) {
        this.stopPlayVfxAssets(entity, fx);
        done.push(entity);
      }
    }
    for (const entity of done) this.world.removeEntity(entity);
  }

  // The top visibility parent supplies the authored scale. Standalone effects use the scene unit.
  private unitOf(entity: Entity): number | undefined {
    let host: Entity | undefined;
    for (let link = entity.tryGetComponent(VisibilityParentComponent); link;) {
      const parent = this.world.getEntityById(link.parent);
      if (!parent) break;
      host = parent;
      link = parent.tryGetComponent(VisibilityParentComponent);
    }
    const world = host?.tryGetComponent(Transform3DComponent)?.getWorldMatrix(this.followHostWorld);
    return world ? Math.hypot(world[0], world[1], world[2]) : undefined;
  }

  private resolveHostWithSkeleton(entity: Entity, fx: ParticleEffectComponent): Entity | undefined {
    const candidates: (string | undefined)[] = [
      fx.emitter?.host,
      fx.clock.kind === 'clip' ? fx.clock.host : undefined,
      entity.tryGetComponent(SocketComponent)?.host,
    ];
    for (const id of candidates) {
      if (!id) continue;
      const host = this.world.getEntityById(id);
      if (host && (host.tryGetComponent(SkeletonComponent) || resolveGLTFModel(host))) return host;
    }
    let cur: Entity | undefined = entity;
    for (let guard = 0; cur && guard < 16; guard++) {
      const link = cur.tryGetComponent(VisibilityParentComponent);
      if (!link) break;
      const parent = this.world.getEntityById(link.parent);
      if (!parent) break;
      if (parent.tryGetComponent(SkeletonComponent) || resolveGLTFModel(parent)) return parent;
      cur = parent;
    }
    return undefined;
  }

  private resolveFollowBoneTargets(
    entity: Entity,
    fx: ParticleEffectComponent,
    cameraWorld: mat4 | undefined,
  ): ReadonlyMap<number, mat4> | undefined {
    const followBones = fx.effect.followBones;
    if (!followBones?.length) return undefined;
    let needsRuntime = false;
    for (const fb of followBones) {
      if (fb.targetNode === -1 && fb.targetPath) {
        needsRuntime = true;
        break;
      }
    }
    if (!needsRuntime) return undefined;

    const host = this.resolveHostWithSkeleton(entity, fx);
    const model = host ? resolveGLTFModel(host) : undefined;
    const skeleton = host?.tryGetComponent(SkeletonComponent);
    const pathIndex = model ? getModelPathIndex(model) : undefined;
    const hostWorld =
      host?.tryGetComponent(Transform3DComponent)?.getWorldMatrix(this.followHostWorld) ??
      this.identity;

    const targets = new Map<number, mat4>();
    for (const fb of followBones) {
      if (fb.targetNode !== -1 || !fb.targetPath) continue;
      const nodeIdx = pathIndex ? findNodeIndexByPath(pathIndex, fb.targetPath) : -1;
      if (nodeIdx >= 0 && model) {
        if (skeleton?.worldMatrices && skeleton.worldMatrices.length >= (nodeIdx + 1) * 16) {
          const offset = nodeIdx * 16;
          for (let k = 0; k < 16; k++) {
            this.followLocalScratch[k] = skeleton.worldMatrices[offset + k];
          }
        } else if (pathIndex) {
          composeModelNodeMatrix(
            model,
            pathIndex,
            nodeIdx,
            this.followLocalScratch,
            this.followNodeScratch,
          );
        } else {
          mat4.identity(this.followLocalScratch);
        }
        const worldMat = mat4.create();
        mat4.multiply(worldMat, hostWorld, this.followLocalScratch);
        targets.set(fb.node, worldMat);
      } else if (cameraWorld && /cam/i.test(fb.targetPath)) {
        // Flip camera basis 180° around Y to match Unity's +Z-forward / +X-left camera space
        const unityCam = mat4.clone(cameraWorld);
        for (let row = 0; row < 3; row++) {
          unityCam[row] = -unityCam[row];
          unityCam[8 + row] = -unityCam[8 + row];
        }
        targets.set(fb.node, unityCam);
      }
    }
    return targets.size > 0 ? targets : undefined;
  }

  private resolveHostEntityVfx(
    entity: Entity,
    fx: ParticleEffectComponent,
  ): EntityRenderVfxComponent | undefined {
    const own = entity.tryGetComponent(EntityRenderVfxComponent);
    if (own) return own;
    const candidates: (string | undefined)[] = [
      fx.emitter?.host,
      fx.clock.kind === 'clip' ? fx.clock.host : undefined,
      entity.tryGetComponent(SocketComponent)?.host,
    ];
    for (const id of candidates) {
      if (!id) continue;
      const vfx = this.world.getEntityById(id)?.tryGetComponent(EntityRenderVfxComponent);
      if (vfx) return vfx;
    }
    let cur: Entity | undefined = entity;
    for (let guard = 0; cur && guard < 16; guard++) {
      const link = cur.tryGetComponent(VisibilityParentComponent);
      if (!link) break;
      const parent = this.world.getEntityById(link.parent);
      if (!parent) break;
      const vfx = parent.tryGetComponent(EntityRenderVfxComponent);
      if (vfx) return vfx;
      cur = parent;
    }
    return undefined;
  }

  private syncPlayVfxAssets(entity: Entity, fx: ParticleEffectComponent): void {
    const assets = fx.effect.playVfxAssets;
    if (!assets?.length || !fx.simulation) return;
    const vfx = this.resolveHostEntityVfx(entity, fx);
    if (!vfx) return;
    const effectTime = fx.simulation.time;

    for (let i = 0; i < assets.length; i++) {
      const asset = assets[i];
      const owner = `${entity.id}:playVfx:${i}`;
      const nodeActive = fx.simulation.nodeToRoot(asset.node, this.playNodeScratch, effectTime);
      if (!nodeActive || effectTime < asset.playTime) {
        // Rewound before trigger time or node deactivated: clear triggered plays so replay works.
        if (vfx.timeline.some((e) => e.owner === owner)) {
          vfx.timeline = vfx.timeline.filter((e) => e.owner !== owner);
        }
        continue;
      }
      if (vfx.timeline.some((e) => e.owner === owner)) continue;

      let triggerAt: number;
      if (vfx.clock.kind === 'clip') {
        if (fx.clock.kind === 'clip') {
          triggerAt = fx.startTime + asset.playTime;
        } else {
          const clipHost = this.world.getEntityById(vfx.clock.host);
          triggerAt = clipHost?.tryGetComponent(AnimGraphComponent)?.current?.elapsed ?? vfx.time;
        }
      } else {
        triggerAt = vfx.elapsed;
      }

      for (const name of asset.entityVfx) {
        if (!name) continue;
        vfx.timeline.push({
          kind: 'play',
          name,
          at: triggerAt,
          helper: ENTITY_ROOT_HELPER,
          force: false,
          owner,
        });
      }
    }
  }

  private stopPlayVfxAssets(entity: Entity, fx: ParticleEffectComponent): void {
    const assets = fx.effect.playVfxAssets;
    if (!assets?.length) return;
    const vfx = this.resolveHostEntityVfx(entity, fx);
    if (!vfx) return;
    const stopAt = vfx.clock.kind === 'clip' ? vfx.time : vfx.elapsed;
    for (let i = 0; i < assets.length; i++) {
      const owner = `${entity.id}:playVfx:${i}`;
      if (vfx.timeline.some((e) => e.owner === owner)) {
        stopRendererVfx(vfx, owner, stopAt);
      }
    }
  }

  // The emitter's past, when the effect rides an animated host that can tell it
  private emitterPoses(fx: ParticleEffectComponent): HostEmitterPoses | undefined {
    const emitter = fx.emitter;
    if (!emitter) return undefined;
    const host = this.world.getEntityById(emitter.host);
    const model = host && resolveGLTFModel(host);
    if (!host || !model) return undefined;
    const world =
      host.tryGetComponent(Transform3DComponent)?.getWorldMatrix(this.emitterHostWorld) ??
      this.identity;
    return this.poses.bind(emitter, model, world) ? this.poses : undefined;
  }
}
