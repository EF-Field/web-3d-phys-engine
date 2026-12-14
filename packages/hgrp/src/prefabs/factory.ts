import type { FactoryRules } from '@factory/rules';
import type { FactoryMeshPart, FactoryVisuals } from '@ecs/components/factory/FactoryComponent';
import type { GLTFMaterial, GLTFModel } from '@renderer/assets/GltfModel';
import type { InstanceAtlas, InstanceMaterial } from '@renderer/frame/types';
import type { FlowMaterial } from '@renderer/material/flow';
import type { IconMaterial } from '@renderer/material/icon';
import { createGltfQuad } from '@renderer/geometry/gltfQuad';
import { createTextAtlas, type TextAtlasLook } from '@renderer/assets/textAtlas';
import type { RawTexture } from '@renderer/assets/rawTexture';
import { isCompressedTexture } from '@renderer/assets/ktx2/types';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import type { HGRPAssetSet } from '../assets/assetSet';
import {
  HGRP_FACTORY_SCHEMA_VERSION,
  type HGRPFactoryCatalog,
  type HGRPFactoryMaterial,
  type HGRPFactoryVat,
} from '../formats/factory';
import { readFactoryRules } from '../readers/factory';
import { readFactoryLights } from '../readers/factoryLights';
import { readFactoryVat } from '../readers/factoryVat';
import { srgbToLinear } from '../frames';

const ROOT = '_factory/';

const BELT_LOOK = { opacity: 0.35, rim: 2, sweep: 1, arrows: 2 };
// A pipe's glass is a faint tint with bright chevrons on it; the fluid inside nearly opaque
const TUBE_LOOK = { opacity: 0.2, arrows: 1.5 };
const FLUID_OPACITY = 0.85;
// The fluid fills the glass's own tube shrunk by this across: the game's fluid mesh is wider than
// the glass and capped at both ends, and only its shader draws it inside
const FLUID_SCALE = 0.75;

// Items ride the belts as their icons lying on the belt; a crafter's recipe shows as its
// product's icon on a plate turned to the camera
const CARGO_ICON: Omit<IconMaterial, 'materialKey'> = {
  materialType: 'icon',
  facing: 'up',
  size: 0.6,
  aspect: 1,
  padding: 0,
  backing: [0, 0, 0, 0],
  cornerRadius: 0,
  doubleSided: true,
};
const RECIPE_ICON: Omit<IconMaterial, 'materialKey'> = {
  materialType: 'icon',
  facing: 'camera',
  size: 1.2,
  aspect: 1,
  padding: 0.14,
  backing: [0.8, 0.82, 0.85, 0.9],
  cornerRadius: 0.18,
  doubleSided: true,
};
// A building's name in its middle, turned to the camera: the text alone, outlined to read over
// the building
const NAME_LOOK: TextAtlasLook = {
  cellWidth: 512,
  cellHeight: 80,
  fontFamily: '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
  fontWeight: 600,
  fontScale: 0.62,
  fill: '#ffffff',
  stroke: { color: 'rgba(0, 0, 0, 0.85)', width: 8 },
};
const NAME_LABEL: Omit<IconMaterial, 'materialKey'> = {
  materialType: 'icon',
  facing: 'camera',
  size: 0.8,
  aspect: NAME_LOOK.cellWidth / NAME_LOOK.cellHeight,
  padding: 0,
  backing: [0, 0, 0, 0],
  cornerRadius: 0,
  doubleSided: true,
};
// Above the belt's surface, so the icon is not lost in it
const CARGO_HEIGHT = 0.12;

// A unit animates as a machine (FactoryVisuals.animations) when its state machine has both
const MACHINE_STATES = ['open', 'close'];

function isMachine(vat: HGRPFactoryVat | undefined): vat is HGRPFactoryVat {
  return vat !== undefined && MACHINE_STATES.every((state) => state in vat.states);
}

// A material whose vertices follow its unit's VAT
function followsVat(material: HGRPFactoryMaterial): boolean {
  return (
    material.floats?._EnableFactoryVAT === 1 && (material.floats._FactoryVATBoneCount ?? 0) > 0
  );
}

// A lit material's emission from its emissive map: the map's red channel takes each building's
// colour (its rest colour the material's per-instance initial value), green and blue the
// material's own [HDR] colours, which only the RGB emissive type reads
function emissionOf(material: HGRPFactoryMaterial): FactoryMeshPart['emission'] {
  const { floats = {}, colors = {} } = material;
  if (material.kind !== 'lit' || floats._EnableEmissiveMap !== 1 || !material.textures.emissive) {
    return undefined;
  }
  const rgb = (name: string): [number, number, number] | undefined => {
    const color = colors[name];
    return color && [color[0], color[1], color[2]];
  };
  const channels = floats._EmissiveType === 1;
  return {
    look: {
      uvSet: floats._EmissiveUVSet === 1 ? 1 : 0,
      green: channels ? rgb('_EmissiveColorG') : undefined,
      blue: channels ? rgb('_EmissiveColorB') : undefined,
      albedo: floats._AlbedoAffectEmissive === 0,
      ignoreExposure: floats._IgnorePostExposure === 1,
    },
    rest: rgb('unity_Float4x5_Param1_InitValue') ?? [1, 1, 1],
  };
}

export interface HGRPFactory {
  readonly catalog: HGRPFactoryCatalog;
  readonly rules: FactoryRules;
  readonly visuals: FactoryVisuals;
}

/**
 * The factory of an asset set: its rules, and the models of every building the rules place,
 * the belt and pipe pieces and the item icons, loaded and ready to draw.
 *
 * The lit materials are read as glTF PBR: base color, normal, the ORM map (occlusion,
 * roughness, metallic), alpha test. The belts' are flow materials: unlit, translucent, their
 * sweep and arrows travelling along the belt. A lit material's emissive map glows per building
 * (FactoryMeshPart.emission, FactoryVisuals.lights).
 */
export async function loadHGRPFactory(set: HGRPAssetSet): Promise<HGRPFactory> {
  const catalog = await set.json<HGRPFactoryCatalog>(
    `${ROOT}factory.json`,
    HGRP_FACTORY_SCHEMA_VERSION,
    'hgrp-cook convert --factory-only',
  );
  const rules = readFactoryRules(catalog);
  const loader = new FactoryLoader(set, catalog);

  const atlas = await loader.atlas();
  const [buildings, straight, left, right, pipe, support] = await Promise.all([
    Promise.all(
      [...rules.buildings.values()].map(async (def) => {
        const building = catalog.buildings[def.id];
        const hasPorts = def.inputs.length > 0 || def.outputs.length > 0;
        const base = building.base && (hasPorts ? building.base.logistic : building.base.plain);
        const units = base ? [building.unit, base] : [building.unit];
        const parts = (await Promise.all(units.map((unit) => loader.unit(unit)))).flat();
        return [def.id, parts] as const;
      }),
    ),
    loader.unit(catalog.belt.pieces.straight),
    loader.unit(catalog.belt.pieces.left),
    loader.unit(catalog.belt.pieces.right),
    loader.unit(catalog.pipe.pieces.straight),
    loader.unit(catalog.pipe.pieces.support),
  ]);
  const glass = pipe.filter((part) => loader.kindOf(part) !== 'fluid');
  const fluid = pipe.find((part) => loader.kindOf(part) === 'fluid');
  // The quad and the icon materials live as long as the atlas they draw from
  const icon = (key: string, look: Omit<IconMaterial, 'materialKey'>): FactoryMeshPart => ({
    assetId: atlas.texture,
    geometryId: ICON_QUAD,
    geometryData: ICON_QUAD_GEOMETRY,
    material: { ...look, materialKey: `factory:icon:${key}` },
    atlas,
  });

  const animations = new Map<string, ReturnType<typeof readFactoryVat>>();
  for (const id of rules.buildings.keys()) {
    const vat = catalog.units[catalog.buildings[id].unit]?.vat;
    if (isMachine(vat)) animations.set(id, readFactoryVat(vat));
  }
  const lights = new Map<string, ReturnType<typeof readFactoryLights>>();
  for (const id of rules.buildings.keys()) {
    const set = catalog.units[catalog.buildings[id].unit]?.lights;
    if (set !== undefined) lights.set(id, readFactoryLights(catalog.lights[set]));
  }

  const ids = [...rules.buildings.keys()];
  const names = await loader.textAtlas(
    'names',
    ids.map((id) => catalog.buildings[id].name || id),
    NAME_LOOK,
  );

  const iconCell = new Map<string, number>();
  for (const [id, item] of Object.entries(catalog.items)) {
    if (item.iconCell !== undefined) iconCell.set(id, item.iconCell);
  }
  return {
    catalog,
    rules,
    visuals: {
      assets: loader.assets(),
      buildings: new Map(buildings),
      animations,
      lights,
      // Piece frames: the straight piece runs along z; the corners are cut so that the left one
      // takes items in moving −x and the right one moving +x (each turning onto +z)
      belt: {
        straight: { parts: straight, turn: 0 },
        left: { parts: left, turn: 1 },
        right: { parts: right, turn: 3 },
      },
      pipe: {
        glass,
        fluid: fluid ? glass.map((part) => ({ ...part, material: fluid.material })) : [],
        fluidScale: FLUID_SCALE,
        support,
        height: catalog.pipe.height,
        tint: fluidTints(catalog),
      },
      cargo: { parts: [icon('cargo', CARGO_ICON)], iconCell, height: CARGO_HEIGHT },
      recipe: icon('recipe', RECIPE_ICON),
      names: {
        part: {
          assetId: names.texture,
          geometryId: ICON_QUAD,
          geometryData: ICON_QUAD_GEOMETRY,
          material: { ...NAME_LABEL, materialKey: 'factory:icon:names' },
          atlas: names,
        },
        cell: new Map(ids.map((id, i) => [id, i])),
      },
    },
  };
}

const ICON_QUAD = 'factory:iconQuad';
const ICON_QUAD_GEOMETRY = createGltfQuad();

class FactoryLoader {
  private readonly units = new Map<string, Promise<FactoryMeshPart[]>>();
  private readonly materials = new Map<string, Promise<InstanceMaterial>>();
  private readonly kinds = new Map<string, HGRPFactoryMaterial['kind']>();
  private readonly vats = new Map<string, Promise<string>>();
  private readonly loaded = new Set<string>();

  constructor(
    private readonly set: HGRPAssetSet,
    private readonly catalog: HGRPFactoryCatalog,
  ) {}

  assets(): string[] {
    return [...this.loaded];
  }

  async atlas(): Promise<InstanceAtlas> {
    const { file, cell, columns } = this.catalog.iconAtlas;
    const texture = await this.texture(file);
    const image = assetRegistry.getAssetData(texture);
    if (!(image instanceof ImageData)) {
      throw new Error(`[hgrp] factory icon atlas ${file} did not decode to an image`);
    }
    return { texture, columns, rows: image.height / cell };
  }

  /** Lines of text drawn into a one-column atlas, a cell per line. */
  async textAtlas(key: string, lines: string[], look: TextAtlasLook): Promise<InstanceAtlas> {
    const texture = `factory:text:${key}`;
    const image = createTextAtlas(lines, look);
    assetRegistry.register(texture, image, {
      type: 'texture',
      dependencies: [],
      memorySize: image.width * image.height * 4,
    });
    this.loaded.add(texture);
    return { texture, columns: 1, rows: Math.max(1, lines.length) };
  }

  /** A unit's primitives, each with its submesh's material, in submesh order. */
  unit(name: string, atlas?: InstanceAtlas): Promise<FactoryMeshPart[]> {
    const key = atlas ? `${name}@atlas` : name;
    let parts = this.units.get(key);
    if (!parts) {
      parts = this.loadUnit(name, atlas);
      this.units.set(key, parts);
    }
    return parts;
  }

  private async loadUnit(name: string, atlas?: InstanceAtlas): Promise<FactoryMeshPart[]> {
    const unit = this.catalog.units[name];
    if (!unit) throw new Error(`[hgrp] factory unit ${name} is not in the catalog`);
    const assetId = `factory:${name}`;
    if (!assetRegistry.getAssetDescriptor(assetId)) {
      await AssetLoader.loadGLB(this.source(unit.file), assetId);
    }
    this.loaded.add(assetId);
    const model = assetRegistry.getAssetData(assetId) as GLTFModel;
    const primitives = model.instances.flatMap((instance) =>
      model.meshes[instance.meshIndex].primitives.map((primitive, index) => ({
        geometryId: `${assetId}_m${instance.meshIndex}_p${index}`,
        geometryData: primitive.geometry,
        index,
      })),
    );
    if (primitives.length !== unit.submeshes.length) {
      throw new Error(
        `[hgrp] factory unit ${name}: ${primitives.length} primitives for ${unit.submeshes.length} submeshes`,
      );
    }
    const vat = isMachine(unit.vat) ? await this.vatTexture(unit.vat) : undefined;
    return Promise.all(
      primitives.map(async ({ geometryId, geometryData, index }) => {
        const material = unit.submeshes[index].material;
        const source = this.catalog.materials[material];
        return {
          assetId,
          geometryId,
          geometryData,
          material: await this.material(material),
          atlas,
          vat: vat !== undefined && followsVat(source) ? vat : undefined,
          emission: emissionOf(source),
        };
      }),
    );
  }

  private material(name: string): Promise<InstanceMaterial> {
    let material = this.materials.get(name);
    if (!material) {
      const source = this.catalog.materials[name];
      if (!source) throw new Error(`[hgrp] factory material ${name} is not in the catalog`);
      material =
        source.kind === 'belt'
          ? this.beltMaterial(name, source)
          : source.kind === 'tube'
            ? this.tubeMaterial(name, source)
            : source.kind === 'fluid'
              ? Promise.resolve(fluidMaterial(name))
              : this.loadMaterial(name, source);
      this.materials.set(name, material);
      this.kinds.set(materialKey(name), source.kind);
    }
    return material;
  }

  /** The catalog kind of a part's material. */
  kindOf(part: FactoryMeshPart): HGRPFactoryMaterial['kind'] | undefined {
    return this.kinds.get(part.material.materialKey);
  }

  private async loadMaterial(name: string, source: HGRPFactoryMaterial): Promise<GLTFMaterial> {
    const { textures, floats, colors } = source;
    const texture = (path: string | undefined) =>
      path === undefined ? Promise.resolve(undefined) : this.texture(path);
    const [baseColor, normal, orm, emissive] = await Promise.all([
      texture(textures.baseColor),
      texture(textures.normal),
      texture(textures.orm),
      texture(textures.emissive),
    ]);
    const alphaTest = floats._EnableAlphaTest === 1;
    const color = colors._BaseColor ?? [1, 1, 1, 1];
    return {
      materialType: 'gltf',
      materialKey: materialKey(name),
      // A plain Color property, authored in sRGB
      baseColorFactor: [
        srgbToLinear(color[0]),
        srgbToLinear(color[1]),
        srgbToLinear(color[2]),
        color[3],
      ],
      baseColorTexture: baseColor,
      metallicFactor: orm ? 1 : 0,
      roughnessFactor: 1,
      metallicRoughnessTexture: orm,
      occlusionTexture: orm,
      occlusionStrength: floats._OcclusionStrength ?? 1,
      normalTexture: normal,
      normalScale: floats._NormalScale ?? 1,
      // The emissive map drives the batch's emission (InstanceBatch.emission), not this factor
      emissiveFactor: [0, 0, 0],
      emissiveTexture: emissive,
      alphaMode: alphaTest ? 'mask' : 'opaque',
      // The shader tests alpha whenever the cutoff is above zero
      alphaCutoff: alphaTest ? (floats._AlphaClipThreshold ?? 0.5) : 0,
      // Unity's Cull: 0 off, 1 front, 2 back
      doubleSided: floats._CullMode === 0,
    };
  }

  // The tint, its speeds and spacings are the material's; how translucent the body is and how
  // bright each layer shows are ours
  private async beltMaterial(name: string, source: HGRPFactoryMaterial): Promise<FlowMaterial> {
    const { textures, floats, colors } = source;
    const [body, sweep, arrows] = await Promise.all(
      [textures.baseColor, textures.blend, textures.blend2].map((path) =>
        path === undefined ? undefined : this.texture(path),
      ),
    );
    const atlas = arrows === undefined ? undefined : this.size(arrows);
    const color = colors._BeltColor ?? [1, 1, 1, 1];
    return {
      materialType: 'flow',
      materialKey: materialKey(name),
      color: [color[0], color[1], color[2], BELT_LOOK.opacity * (floats._BeltColorAlpha ?? 1)],
      bodyTexture: body,
      rimIntensity: BELT_LOOK.rim,
      sweep: {
        texture: sweep,
        speed: floats._BlendTexSpeed ?? 0,
        spacing: floats._BlendTexSpace ?? 1,
        intensity: BELT_LOOK.sweep,
      },
      arrows: {
        texture: arrows,
        speed: floats._ArrowUVSpeed ?? 0,
        spacing: floats._ArrowUVSpace ?? 1,
        intensity: BELT_LOOK.arrows,
        cell: 0,
        columns: atlas ? atlas.width / atlas.height : 1,
      },
      doubleSided: floats._CullMode === 0,
    };
  }

  // The glass's colour and its chevrons are the material's; how faint the glass is and how
  // bright the chevrons show are ours. The chevrons travel with the fluid (the batch's carry
  // speed), one pair per cell
  private async tubeMaterial(name: string, source: HGRPFactoryMaterial): Promise<FlowMaterial> {
    const { textures, floats, colors } = source;
    const arrows = textures.arrows === undefined ? undefined : await this.texture(textures.arrows);
    const glass = colors._GlassColor ?? [1, 1, 1, 1];
    return {
      materialType: 'flow',
      materialKey: materialKey(name),
      color: [
        srgbToLinear(glass[0]),
        srgbToLinear(glass[1]),
        srgbToLinear(glass[2]),
        TUBE_LOOK.opacity,
      ],
      rimIntensity: 0,
      sweep: { speed: 0, spacing: 1, intensity: 0 },
      arrows: {
        texture: arrows,
        speed: floats._FlowSpeed ?? 0,
        spacing: 1,
        intensity: TUBE_LOOK.arrows,
        cell: 0,
        columns: 1,
      },
      doubleSided: floats._CullMode === 0,
    };
  }

  private vatTexture(vat: HGRPFactoryVat): Promise<string> {
    let texture = this.vats.get(vat.texture);
    if (!texture) {
      texture = this.loadVatTexture(vat);
      this.vats.set(vat.texture, texture);
    }
    return texture;
  }

  // RGBA half floats, 8 bytes a texel
  private async loadVatTexture(vat: HGRPFactoryVat): Promise<string> {
    const id = `factory:${vat.texture}`;
    if (!assetRegistry.getAssetDescriptor(id)) {
      const data = await this.source(vat.texture).read();
      const [width, height] = vat.size;
      if (data.byteLength !== width * height * 8) {
        throw new Error(`[hgrp] factory VAT ${vat.texture} is not ${width}×${height} RGBA16F`);
      }
      const texture: RawTexture = {
        kind: 'raw',
        format: 'rgba16float',
        width,
        height,
        bytesPerTexel: 8,
        data,
      };
      assetRegistry.register(id, texture, {
        type: 'texture',
        dependencies: [],
        memorySize: data.byteLength,
      });
    }
    this.loaded.add(id);
    return id;
  }

  private size(texture: string): { width: number; height: number } {
    const data = assetRegistry.getAssetData(texture);
    if (!(data instanceof ImageData) && !isCompressedTexture(data)) {
      throw new Error(`[hgrp] factory texture ${texture} did not decode to an image`);
    }
    return data;
  }

  private async texture(path: string): Promise<string> {
    const id = `factory:${path}`;
    await AssetLoader.loadTexture(this.source(path), id);
    this.loaded.add(id);
    return id;
  }

  private source(path: string) {
    const source = this.set.file(`${ROOT}${path}`);
    if (!source) throw new Error(`[hgrp] the asset set does not publish ${ROOT}${path}`);
    return source;
  }
}

function materialKey(name: string): string {
  return `factory:${name}`;
}

// What a pipe carries, tinted per instance with its fluid's colour (FactoryVisuals.pipe.tint)
function fluidMaterial(name: string): FlowMaterial {
  return {
    materialType: 'flow',
    materialKey: materialKey(name),
    color: [1, 1, 1, FLUID_OPACITY],
    rimIntensity: 0,
    sweep: { speed: 0, spacing: 1, intensity: 0 },
    arrows: { speed: 0, spacing: 1, intensity: 0, cell: 0, columns: 1 },
    doubleSided: true,
  };
}

/** Each fluid's colour in a pipe, linear. */
function fluidTints(catalog: HGRPFactoryCatalog): Map<string, [number, number, number]> {
  const tints = new Map<string, [number, number, number]>();
  for (const [id, item] of Object.entries(catalog.items)) {
    if (item.color)
      tints.set(id, [
        srgbToLinear(item.color[0]),
        srgbToLinear(item.color[1]),
        srgbToLinear(item.color[2]),
      ]);
  }
  return tints;
}
