import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { entityTimeScale } from '../combat/TimeDilationSystem';
import { Mesh3DComponent } from '../../components/physics/mesh/Mesh3DComponent';
import { AfterImageGhostComponent } from '../../components/rendering/AfterImageGhostComponent';
import type { EntityRenderVfxAsset } from '@renderer/assets/vfx/resources';
import {
  ENTITY_ROOT_HELPER,
  EntityRenderVfxComponent,
  EntityRenderVfxContribution,
} from '../../components/rendering/EntityRenderVfxComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import {
  ENTITY_VFX_RENDERER_MASK_ALL,
  ENTITY_VFX_RENDERER_NORMAL,
} from '@renderer/assets/vfx/entityTypes';
import type { EntityVfxAfterImage } from '@renderer/assets/vfx/entityTypes';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { AnimGraphInstance, compileAnimGraph } from '@animation/graph/program';
import type { RenderEntityVfx } from '@renderer/frame/types';
import { mat4, vec3 } from 'gl-matrix';
import { growByInstanceBounds, resolveGLTFModel } from '../animation/skeletonModel';
import { AfterImageCapture, afterImageCaptures, afterImageWrites } from './entityVfx/afterImage';
import { EntityVfxEvent, EntityVfxPlayback, resolvePlayback } from './entityVfx/playback';
import { freeClockTime } from './freeClock';
import { VisibilityParentComponent } from '../../components/rendering/VisibilityParentComponent';
import {
  additiveWrites,
  cutoffFrame,
  dissolveWrites,
  emptyWrites,
  MaterialWrites,
  mergeWrites,
  setParamsWrites,
  WorldBounds,
} from './entityVfx/writes';

/** EntityRenderHelper._GetRenderersOfRendererMask: whether `mask` selects a renderer type. */
export function rendererMaskSelects(mask: number, rendererType: number): boolean {
  return mask === ENTITY_VFX_RENDERER_MASK_ALL || (mask | (1 << rendererType)) === mask;
}

/** The renderer type of an entity's glTF mesh instance. */
export function instanceRendererType(vfx: EntityRenderVfxComponent, instance: number): number {
  return vfx.rendererTypes[instance] ?? ENTITY_VFX_RENDERER_NORMAL;
}

/**
 * The entity render VFX on a draw of one of the entity's mesh instances: the effects of the
 * instance's helper whose renderer mask selects it, their overrides merged in play order (a
 * later write wins), their overlays in that order.
 */
export function instanceEntityVfx(
  vfx: EntityRenderVfxComponent,
  instanceIndex: number,
  contributions: readonly EntityRenderVfxContribution[] = vfx.contributions,
): Omit<RenderEntityVfx, 'key'> | undefined {
  const rendererType = instanceRendererType(vfx, instanceIndex);
  const helper = vfx.helperOf(instanceIndex);
  const selected = contributions.filter(
    (c) => c.helper === helper && rendererMaskSelects(c.rendererMask, rendererType),
  );
  if (selected.length === 0) return undefined;
  let override: MaterialWrites | undefined;
  for (const c of selected) {
    if (!c.override) continue;
    override ??= emptyWrites();
    mergeWrites(override, c.override);
  }
  return { override, overlays: selected.flatMap((c) => (c.overlay ? [c.overlay] : [])) };
}

// Stands in for a cutoff effect's plane in a preload: the plane moves values, not pipelines
const PRELOAD_CUTOFF = { min: 0, max: 1, direction: vec3.fromValues(0, 1, 0) };

/**
 * What the effects an entity has registered draw once they play, for a render preload
 * (WebGPURenderSystem.preload): each effect's contribution as at its start, on every helper of
 * the entity — the writes that decide a draw's pipeline (keywords, textures) are the same at
 * any time — and the materials its afterimage ghosts draw with.
 */
export function entityVfxPreload(vfx: EntityRenderVfxComponent): {
  contributions: EntityRenderVfxContribution[];
  ghostMaterials: NonNullable<EntityRenderVfxAsset['capture']>[];
} {
  const helpers = new Set([
    ENTITY_ROOT_HELPER,
    ...vfx.instanceHelpers.filter((h) => h !== undefined),
  ]);
  const contributions: EntityRenderVfxContribution[] = [];
  const ghostMaterials: NonNullable<EntityRenderVfxAsset['capture']>[] = [];
  for (const [name, asset] of vfx.effects) {
    const { effect } = asset;
    const playback = { name, playAt: 0, endAt: undefined, finalAt: undefined };
    const cutoff = effect.cutoff ? PRELOAD_CUTOFF : undefined;
    for (const helper of helpers) {
      if (effect.kind === 'dissolve') {
        contributions.push({
          name,
          helper,
          rendererMask: effect.rendererMask,
          override: dissolveWrites({ ...playback, effect }, 0, cutoff, asset.dissolveTexture),
        });
      } else if (effect.kind === 'additive' && asset.overlay) {
        contributions.push({
          name,
          helper,
          rendererMask: effect.rendererMask,
          overlay: {
            ...asset.overlay,
            override: additiveWrites({ ...playback, effect }, 0, cutoff),
          },
        });
      }
    }
    if (effect.kind === 'afterImage' && asset.capture) ghostMaterials.push(asset.capture);
  }
  return { contributions, ghostMaterials };
}

// An afterimage ghost the frame wants, by AfterImageGhostComponent.key
interface WantedGhost {
  host: Entity;
  vfx: EntityRenderVfxComponent;
  helper: number;
  effect: EntityVfxAfterImage;
  capture: AfterImageCapture;
}

/**
 * Evaluates every entity's render VFX for the frame: advances its clock, folds its play / stop
 * calls into what is playing, and turns each playing effect into the material state its draws
 * get. Runs after the pose and the sockets have placed the frame's transforms (the cutoff plane
 * follows the renderers' bounds) and before WebGPURenderSystem extracts the draws.
 *
 * Afterimage effects draw no state of their own entity: their ghosts are entities of their own
 * (AfterImageGhostComponent), which this system keeps in step with the captures alive.
 */
export class EntityRenderVfxSystem extends System {
  private readonly entityWorld = mat4.create();

  constructor() {
    super('EntityRenderVfxSystem', SystemPriorities.ENTITY_VFX, 'render');
  }

  update(deltaTime: number): void {
    const ghosts = new Map<string, WantedGhost>();
    for (const entity of this.world.getEntitiesWithComponents([EntityRenderVfxComponent])) {
      const vfx = entity.getComponent<EntityRenderVfxComponent>(
        EntityRenderVfxComponent.componentName,
      );
      vfx.time = this.clockTime(vfx, deltaTime * entityTimeScale(this.world, entity));
      vfx.contributions = this.contributions(entity, vfx);
      this.wantedGhosts(entity, vfx, ghosts);
    }
    this.updateGhosts(ghosts);
  }

  private clockTime(vfx: EntityRenderVfxComponent, deltaTime: number): number {
    if (vfx.clock.kind === 'free') {
      vfx.elapsed = freeClockTime(vfx.clock.paused, vfx.elapsed, deltaTime);
      return vfx.elapsed;
    }
    const host = this.world.getEntityById(vfx.clock.host);
    // Without its host the effects hold where they are
    return host?.tryGetComponent(AnimGraphComponent)?.current?.elapsed ?? vfx.time;
  }

  private contributions(
    entity: Entity,
    vfx: EntityRenderVfxComponent,
  ): EntityRenderVfxContribution[] {
    const playing = this.playing(vfx);
    const model = resolveGLTFModel(entity);
    const transform = entity.tryGetComponent(Transform3DComponent);
    if (playing.length === 0 || !model || !transform) return [];
    const world = transform.getWorldMatrix(this.entityWorld);

    const out: EntityRenderVfxContribution[] = [];
    for (const { helper, playback } of playing) {
      const asset = vfx.effects.get(playback.name)!;
      const { effect } = playback;
      const cutoff = effect.cutoff
        ? cutoffFrame(
            effect.cutoff,
            world,
            this.bounds(entity, vfx, model, world, helper, effect.rendererMask),
          )
        : undefined;
      if (effect.kind === 'dissolve') {
        const p = playback as EntityVfxPlayback & { effect: typeof effect };
        out.push({
          name: playback.name,
          helper,
          rendererMask: effect.rendererMask,
          override: dissolveWrites(p, vfx.time, cutoff, asset.dissolveTexture),
        });
      } else if (effect.kind === 'setParams') {
        const p = playback as EntityVfxPlayback & { effect: typeof effect };
        const { masked, everyRenderer } = setParamsWrites(p, vfx.time);
        const parts: [number, MaterialWrites][] = [
          [effect.rendererMask, masked],
          [ENTITY_VFX_RENDERER_MASK_ALL, everyRenderer],
        ];
        for (const [rendererMask, override] of parts) {
          if (Object.keys(override.vectors).length + Object.keys(override.floats).length === 0) {
            continue;
          }
          out.push({ name: playback.name, helper, rendererMask, override });
        }
      } else if (effect.kind === 'additive' && asset.overlay) {
        const p = playback as EntityVfxPlayback & { effect: typeof effect };
        out.push({
          name: playback.name,
          helper,
          rendererMask: effect.rendererMask,
          overlay: { ...asset.overlay, override: additiveWrites(p, vfx.time, cutoff) },
        });
      }
    }
    return out;
  }

  private callsByHelper(vfx: EntityRenderVfxComponent): Map<number, EntityVfxEvent[]> {
    const byHelper = new Map<number, EntityVfxEvent[]>();
    for (const event of [...vfx.events, ...vfx.timeline]) {
      const calls = byHelper.get(event.helper);
      if (calls) calls.push(event);
      else byHelper.set(event.helper, [event]);
    }
    return byHelper;
  }

  private wantedGhosts(
    entity: Entity,
    vfx: EntityRenderVfxComponent,
    out: Map<string, WantedGhost>,
  ): void {
    for (const [helper, calls] of this.callsByHelper(vfx)) {
      for (const name of new Set(calls.map((call) => call.name))) {
        const asset = vfx.effects.get(name);
        const effect = asset?.effect;
        if (effect?.kind !== 'afterImage' || !asset?.capture) continue;
        if (vfx.priorityFilter !== 0 && effect.priority < vfx.priorityFilter) continue;
        for (const capture of afterImageCaptures(effect, calls, vfx.time)) {
          const key = `${entity.id}|${helper}|${name}|${capture.playAt}|${capture.index}`;
          out.set(key, { host: entity, vfx, helper, effect, capture });
        }
      }
    }
  }

  // The ghost entities follow the captures: a new capture gets its entity, a capture gone
  // takes its entity with it, and each ghost's material writes follow its age
  private updateGhosts(wanted: Map<string, WantedGhost>): void {
    const existing = new Map<string, Entity>();
    for (const entity of this.world.getEntitiesWithComponents([AfterImageGhostComponent])) {
      const key = entity.getComponent<AfterImageGhostComponent>(
        AfterImageGhostComponent.componentName,
      ).key;
      if (wanted.has(key)) existing.set(key, entity);
      else this.world.removeEntity(entity);
    }
    for (const [key, spec] of wanted) {
      const entity = existing.get(key) ?? this.createGhost(key, spec);
      if (!entity) continue;
      entity.getComponent<AfterImageGhostComponent>(
        AfterImageGhostComponent.componentName,
      ).override = afterImageWrites(spec.effect, spec.vfx.time - spec.capture.at);
      // Drawn (with its host, VisibilityParentComponent) once its frozen pose has been composed
      // (the frame after it is made)
      const skeleton = entity.tryGetComponent(SkeletonComponent);
      entity.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName).visible =
        skeleton?.initialized ?? true;
    }
  }

  /**
   * _Capture: a copy of the host's renderers of the helper that the effect's mask selects, left
   * where the host stands, posed by the host's clip at the capture time. The pose comes from
   * sampling the clip rather than copying this frame's, so a ghost made late (a seek past its
   * capture) still holds the capture's pose; a capture from before the clip the host plays now
   * has no clip time left to sample and takes the clip's start.
   */
  private createGhost(key: string, spec: WantedGhost): Entity | undefined {
    const { host, vfx, helper, effect, capture } = spec;
    const model = resolveGLTFModel(host);
    const asset = vfx.effects.get(effect.name)!.capture!;
    const hostTransform = host.tryGetComponent(Transform3DComponent);
    if (!model || !hostTransform) return undefined;
    const hostRender = host.tryGetComponent(MeshRenderComponent);
    const hostSkeleton = host.tryGetComponent(SkeletonComponent);
    const hostPlaying = host.tryGetComponent(AnimGraphComponent)?.current;

    const ghost = this.world.createEntity('object');
    ghost.setLabel(`${host.getLabel()}/${effect.name}#${capture.index}`);
    ghost.addComponent(this.world.createComponent(VisibilityParentComponent, { parent: host.id }));
    ghost.addComponent(
      this.world.createComponent(Mesh3DComponent, {
        descriptor: {
          ...host.getComponent<Mesh3DComponent>(Mesh3DComponent.componentName).descriptor,
        },
      }),
    );
    const transform = this.world.createComponent(Transform3DComponent, {
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    }) as Transform3DComponent;
    transform.parentMatrix = hostTransform.getWorldMatrix(new Float32Array(16));
    ghost.addComponent(transform);
    if (hostSkeleton) {
      ghost.addComponent(this.world.createComponent(SkeletonComponent, {}));
      if (hostPlaying) {
        const { clip, loop, speed } = hostPlaying;
        const graph = new AnimGraphInstance(
          compileAnimGraph({
            name: 'capture',
            root: { kind: 'clip', clip: clip.name, loop, speed },
          }),
        );
        // The host's played time at the capture: its clock runs on with the clip's
        graph.seek(Math.max(hostPlaying.elapsed - (vfx.time - capture.at), 0));
        ghost.addComponent(
          this.world.createComponent(AnimGraphComponent, { graph, playing: false }),
        );
      }
    }
    const render = this.world.createComponent(MeshRenderComponent, {
      visible: false,
      castShadow: false,
    }) as MeshRenderComponent;
    model.instances.forEach((_, index) => {
      render.setInstanceVisible(
        index,
        (hostRender?.isInstanceVisible(index) ?? true) &&
          vfx.helperOf(index) === helper &&
          rendererMaskSelects(effect.rendererMask, instanceRendererType(vfx, index)),
      );
    });
    ghost.addComponent(render);
    ghost.addComponent(
      this.world.createComponent(AfterImageGhostComponent, {
        host: host.id,
        key,
        materialKey: asset.materialKey,
        material: asset.material,
      }),
    );
    this.world.addEntity(ghost);
    return ghost;
  }

  // Each helper folds the calls made to it: its own state machine over its own effects
  private playing(
    vfx: EntityRenderVfxComponent,
  ): { helper: number; playback: EntityVfxPlayback }[] {
    return [...this.callsByHelper(vfx)].flatMap(([helper, calls]) =>
      resolvePlayback((name) => vfx.effects.get(name)?.effect, calls, vfx.time)
        .filter(({ effect }) => vfx.priorityFilter === 0 || effect.priority >= vfx.priorityFilter)
        .map((playback) => ({ helper, playback })),
    );
  }

  // GetRendererBounds: the world bounds of the helper's renderers the effect applies to
  private bounds(
    entity: Entity,
    vfx: EntityRenderVfxComponent,
    model: GLTFModel,
    world: mat4,
    helper: number,
    rendererMask: number,
  ): WorldBounds {
    const render = entity.tryGetComponent(MeshRenderComponent);
    const skeleton = entity.tryGetComponent(SkeletonComponent);
    const min = vec3.fromValues(Infinity, Infinity, Infinity);
    const max = vec3.fromValues(-Infinity, -Infinity, -Infinity);
    model.instances.forEach((instance, index) => {
      if (render && !render.isInstanceVisible(index)) return;
      if (skeleton && !skeleton.isNodeActive(instance.node)) return;
      if (vfx.helperOf(index) !== helper) return;
      if (!rendererMaskSelects(rendererMask, instanceRendererType(vfx, index))) return;
      for (const { geometry } of model.meshes[instance.meshIndex].primitives) {
        growByInstanceBounds(min, max, world, instance, geometry, skeleton);
      }
    });
    return { min, max };
  }
}
