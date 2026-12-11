import {
  FrameData,
  ParticleBatch,
  RenderData,
  RenderEntityVfx,
  RenderMaterialOverride,
} from '../../../frame/types';
import { type FamilyMaterialDescriptor, isFamilyMaterial } from '../../../material/types';
import type { MaterialFamilies } from '../../core/materialFamily';
import { entityRoot, type ResourceGraph } from '../../core/resourceGraph';

/** Where override textures come from: the asset registry, keyed by the texture's URL. */
export interface EntityVfxTextureSource {
  // Whether the URL is registered and decoded
  has(url: string): boolean;
  // Fetch, decode and register the URL under itself
  load(url: string): Promise<void>;
}

/**
 * Entity VFX Resolver
 *
 * Turns the entity render VFX on a frame's draws (RenderData.vfx) into plain draws, before any
 * pass reads the frame: a draw under a material override becomes the same draw with the
 * overridden material, and each overlay becomes one more draw of the host's geometry, pose and
 * transform slot (its geometryId, uniformKey and skinKey) under the overlay's material, right
 * after the host — the blend state of that material sorts it into the transparent list, whose
 * stable sort keeps the overlays in their declared order over their host.
 *
 * An overridden material is a material of its own: its parameters change every frame and must
 * not reach the other draws that share the base material, so it gets its own materialKey —
 * the base key plus the draw's vfx.key — and every GPU cache keyed by materialKey (the uniform
 * buffer the binder rewrites each frame, the bind groups) follows. A bind group is built once
 * per key, with the textures the material named then, so a change of the override's texture
 * set moves the material to a fresh key rather than leaving the old textures bound.
 *
 * A particle batch under a material override (ParticleBatch.override) is resolved the same way:
 * its material is derived under the batch's own key (the base key plus its batchKey), held by
 * the batch's entity.
 *
 * Override textures are URLs. Each is loaded into the asset registry once, under its URL, and
 * the frame waits for the load: a bind group built before it would keep the fallback texture.
 * Renderer-private, constructor-wired — same rules as the passes.
 *
 * A derived materialKey belongs to the entity whose draw derived it (its vfx.key names that
 * entity): the resolver declares the entity's root its holder, so the material's GPU
 * resources and the texture-set record kept here go when the entity does (resourceGraph.ts).
 * A derived draw carries no assetId for the same reason: what the binder creates for it is
 * the entity's (drawOwnership.ts), never the asset's.
 */
export class EntityVfxResolver {
  // Per derived material (by base key + vfx key): its texture set and the generation that
  // set put into its materialKey
  private readonly textureGenerations = new Map<
    string,
    { signature: string; generation: number }
  >();
  private readonly loads = new Map<string, Promise<boolean>>();
  private readonly reported = new Set<string>();
  private readonly generationOwner = {
    forget: (id: string) => this.textureGenerations.delete(id),
  };

  constructor(
    private readonly textures: EntityVfxTextureSource,
    private readonly graph: ResourceGraph,
    private readonly families: MaterialFamilies,
  ) {}

  /**
   * `report`: whether what does not apply (an override on a material that takes none, a property the
   * material does not read) is reported — by a draw, not by a preload, which applies every
   * effect a renderer may get to it at once.
   */
  async resolve(frameData: FrameData, report = true): Promise<FrameData> {
    const particles = frameData.particles.some((batch) => batch.override)
      ? frameData.particles.map((batch) => this.particleDraw(batch, report))
      : frameData.particles;
    if (!frameData.renderables.some((renderable) => renderable.vfx)) {
      return particles === frameData.particles ? frameData : { ...frameData, particles };
    }
    await this.loadTextures(frameData.renderables);

    const renderables: RenderData[] = [];
    for (const renderable of frameData.renderables) {
      const vfx = renderable.vfx;
      if (!vfx) {
        renderables.push(renderable);
        continue;
      }
      renderables.push(this.hostDraw(renderable, vfx, report));
      vfx.overlays.forEach((overlay, index) => {
        const derived = this.derive(
          renderable.entityId,
          overlay.material,
          overlay.override,
          `${overlay.materialKey}#vfx:${vfx.key}/${index}`,
          report,
        );
        if (!derived) return;
        renderables.push({
          ...renderable,
          assetId: undefined,
          material: derived.material,
          materialKey: derived.materialKey,
          vfx: undefined,
        });
      });
    }
    return { ...frameData, renderables, particles };
  }

  private particleDraw(batch: ParticleBatch, report: boolean): ParticleBatch {
    if (!batch.override || !isFamilyMaterial(batch.material)) return batch;
    const derived = this.derive(
      batch.entityId,
      batch.material,
      batch.override,
      `${batch.materialKey}#vfx:${batch.batchKey}`,
      report,
    );
    if (!derived) return batch;
    return { ...batch, ...derived, override: undefined };
  }

  private hostDraw(renderable: RenderData, vfx: RenderEntityVfx, report: boolean): RenderData {
    if (!vfx.override) {
      return { ...renderable, vfx: undefined };
    }
    if (!isFamilyMaterial(renderable.material)) {
      if (renderable.material.materialType === 'gltf' && vfx.override.alphaScale !== undefined) {
        const baseColor = renderable.material.baseColorFactor ?? [1, 1, 1, 1];
        const nextColor: [number, number, number, number] = [
          baseColor[0],
          baseColor[1],
          baseColor[2],
          baseColor[3] * vfx.override.alphaScale,
        ];
        const materialKey = `${renderable.materialKey}#vfx:${vfx.key}`;
        this.graph.hold(materialKey, entityRoot(renderable.entityId));
        return {
          ...renderable,
          assetId: undefined,
          materialKey,
          material: {
            ...renderable.material,
            materialKey,
            baseColorFactor: nextColor,
            alphaMode:
              nextColor[3] < 1 && renderable.material.alphaMode === 'opaque'
                ? 'blend'
                : renderable.material.alphaMode,
          },
          vfx: undefined,
        };
      }
      if (report) {
        this.reportOnce(
          `host:${renderable.materialKey}`,
          `[EntityVfx] ${renderable.materialKey}: its material takes no material override`,
        );
      }
      return { ...renderable, vfx: undefined };
    }
    const derived = this.derive(
      renderable.entityId,
      renderable.material,
      vfx.override,
      `${renderable.materialKey}#vfx:${vfx.key}`,
      report,
    );
    if (!derived) {
      if (report)
        this.reportOnce(
          `host:${renderable.materialKey}`,
          `[EntityVfx] ${renderable.materialKey}: its material takes no material override`,
        );
      return { ...renderable, vfx: undefined };
    }
    return { ...renderable, assetId: undefined, ...derived, vfx: undefined };
  }

  // Undefined when the material's family takes no overrides
  private derive(
    entityId: number,
    base: FamilyMaterialDescriptor,
    override: RenderMaterialOverride,
    key: string,
    report: boolean,
  ): { material: FamilyMaterialDescriptor; materialKey: string } | undefined {
    const applyOverride = this.families.of(base.materialType)?.applyOverride;
    if (!applyOverride) return undefined;
    const signature = Object.entries(override.textures)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([slot, url]) => `${slot}=${url}`)
      .join('|');
    this.graph.hold(key, entityRoot(entityId));
    let entry = this.textureGenerations.get(key);
    if (!entry) {
      entry = { signature, generation: 0 };
      this.textureGenerations.set(key, entry);
      this.graph.track(key, entry, this.generationOwner);
    } else if (entry.signature !== signature) {
      entry.signature = signature;
      entry.generation++;
    }
    const materialKey = entry.generation === 0 ? key : `${key}~${entry.generation}`;
    if (materialKey !== key) this.graph.hold(materialKey, key);

    const material = applyOverride(
      base,
      override,
      materialKey,
      (url) => (this.textures.has(url) ? url : undefined),
      report ? (id, message) => this.reportOnce(id, message) : () => {},
    );
    return { material, materialKey };
  }

  private async loadTextures(renderables: readonly RenderData[]): Promise<void> {
    const urls = new Set<string>();
    for (const { vfx } of renderables) {
      for (const override of [vfx?.override, ...(vfx?.overlays ?? []).map((o) => o.override)]) {
        Object.values(override?.textures ?? {}).forEach((url) => urls.add(url));
      }
    }
    await Promise.all([...urls].map((url) => this.load(url)));
  }

  // Resolves false on a failed load: the material keeps its own texture for that slot.
  private load(url: string): Promise<boolean> {
    let load = this.loads.get(url);
    if (!load) {
      load = this.textures.has(url)
        ? Promise.resolve(true)
        : this.textures.load(url).then(
            () => true,
            (error) => {
              console.warn(`[EntityVfx] override texture ${url} failed to load`, error);
              return false;
            },
          );
      this.loads.set(url, load);
    }
    return load;
  }

  private reportOnce(id: string, message: string): void {
    if (!this.reported.has(id)) {
      this.reported.add(id);
      console.warn(message);
    }
  }
}
