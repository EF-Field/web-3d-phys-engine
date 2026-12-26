// _scenes/, as hgrp-cook scenes writes it: static scenes drawn as instance batches. Everything is
// in the engine frame, in metres.

export const HGRP_SCENE_SCHEMA_VERSION = 1;

/** _scenes/index.json */
export interface HGRPSceneIndex {
  schemaVersion: number;
  scenes: { id: string; name: string; kind: string; file: string }[];
}

/** A map's UVs: those of a set, uv · scale + offset. */
export interface HGRPSceneUv {
  uvSet: 0 | 1;
  scale: [number, number];
  offset: [number, number];
}

export interface HGRPSceneMaterial {
  name: string;
  /**
   * Files under _scenes/textures/: ORM is glTF's packing (occlusion, roughness, metallic); the
   * emission map's channels glow in `emission`'s colours.
   */
  textures: { baseColor?: string; normal?: string; orm?: string; emission?: string };
  /** Linear HDR colour per channel of the emission map; absent channels stay dark. */
  emission?: {
    red?: [number, number, number];
    green?: [number, number, number];
    blue?: [number, number, number];
    uvSet: 0 | 1;
    /** The power of n·v the green and blue glow fades by, light from beneath the surface. */
    falloff?: number;
    /** Multiplied by the surface's base colour. */
    albedo: boolean;
  };
  /** How the base color map is laid out where it is not the first UV set as it is. */
  baseColorUv?: HGRPSceneUv;
  /** The same of the normal and ORM maps. */
  surfaceUv?: HGRPSceneUv;
  /** Linear RGBA. */
  baseColor: [number, number, number, number];
  metallic: number;
  roughness: number;
  occlusionStrength: number;
  normalScale: number;
  alpha: 'opaque' | 'mask' | 'blend';
  alphaCutoff: number;
  doubleSided: boolean;
}

/** Instances `first .. first + count` of the scene's instance file, all drawing one submesh. */
export interface HGRPSceneBatch {
  mesh: number;
  submesh: number;
  material: number;
  first: number;
  count: number;
  /** The scene's states it is shown in (`HGRPScene.variants`); absent, all of them. */
  variants?: string[];
  /** What figures stand and walk on, never cut away from the camera's view. */
  ground?: boolean;
}

/** A light standing in a room. */
export interface HGRPSceneLight {
  name: string;
  kind: 'spot' | 'point';
  position: [number, number, number];
  /** The way it shines. */
  direction: [number, number, number];
  /** Linear RGB, before intensity. */
  color: [number, number, number];
  intensity: number;
  range: number;
  /** Full apex angles of a spot light, degrees. */
  innerCone: number;
  outerCone: number;
  specular: number;
  /** What the character shading takes of it, as a character's own lights have it. */
  falloffExponent: number;
  npr: { type: number; params: [number, number, number, number] };
  charactersOnly: boolean;
  variants?: string[];
}

/** A room's reflection probe. */
export interface HGRPSceneReflection {
  /**
   * The cubemap under _scenes/: RGBA half floats, its six faces (+x −x +y −y +z −z) one after the
   * other, level after level.
   */
  file: string;
  size: number;
  mips: number;
  center: [number, number, number];
  /** Half the edges of the box its reflections are projected onto, when `boxProjection`. */
  halfExtents: [number, number, number];
  boxProjection: boolean;
  intensity: number;
  /**
   * The irradiance a white surface reflects there: nine second order coefficients a channel, red
   * first, of (1, y, z, x, xy, yz, 3zz - 1, xz, xx - yy).
   */
  irradiance: number[];
}

/** A scene's baked indirect light, a grid of probes over the space its spawn point is in. */
export interface HGRPSceneIrradiance {
  /**
   * The probes under _scenes/: RGBA half floats, x fastest, then y, then z, a grid per channel, red
   * first. A white surface facing n reflects dot(rgba, (n, 1)) of the channel.
   */
  file: string;
  size: [number, number, number];
  /** The first probe, and the metres from one to the next along every axis. */
  origin: [number, number, number];
  spacing: number;
  /** The mean irradiance, by luminance, at a figure's height. */
  reference: number;
}

/** The `kind` of a level cut to what one cutscene's cameras see: a set for that cutscene alone. */
export const HGRP_CUTSCENE_SCENE = 'cutscene';

/** _scenes/<id>/scene.json */
export interface HGRPScene {
  schemaVersion: number;
  id: string;
  name: string;
  kind: string;
  /**
   * Where a figure enters the scene, and the degrees about +y it faces; a cutscene's own scene has
   * the cutscene stand there.
   */
  spawn: { position: [number, number, number]; yaw: number };
  bounds: { min: [number, number, number]; max: [number, number, number] };
  /** Geometry glbs under _scenes/: one primitive per submesh, no materials. */
  meshes: { file: string; submeshes: number }[];
  materials: HGRPSceneMaterial[];
  batches: HGRPSceneBatch[];
  /**
   * Float32 instance transforms under _scenes/: per instance the three affine rows of its
   * matrix (12 floats), in batch order.
   */
  instances: string;
  /** The states a room can be in (its star ratings), the first the default. */
  variants?: string[];
  /** A room's own lights; a scene without is lit by the stage. */
  lights?: HGRPSceneLight[];
  reflection?: HGRPSceneReflection;
  irradiance?: HGRPSceneIrradiance;
  /** A room's bloom, as authored: the threshold in gamma, the scatter a 0..1 slider. */
  bloom?: { threshold: number; intensity: number; scatter: number };
}
