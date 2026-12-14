import { mat4 } from 'gl-matrix';
import { uniformFloat64 } from 'pure-rand/distribution/uniformFloat64';
import { mersenne } from 'pure-rand/generator/mersenne';
import { createNoise2D, type NoiseFunction2D } from 'simplex-noise';
import type { GLTFMaterial } from '@renderer/assets/GltfModel';
import type { GeometryData } from '@renderer/geometry/GeometryFactory';
import type { Entity } from '../core/ecs/Entity';
import type { World } from '../core/ecs/World';
import { createSceneryPieces } from './scenery';

/**
 * A landscape about a flat middle, in metres: the middle (`flat` across) stays at the ground's
 * height, hills rise over `ramp` beyond it, and mountains `mountain` high stand toward the
 * edge, `radius` out. Its shape is a seed's.
 */
export interface TerrainParams {
  seed: number;
  // m: the radius of the flat middle, and the width over which the hills rise from it
  flat: number;
  ramp: number;
  // m: how far the land reaches
  radius: number;
  // m: the hills' and the mountains' height
  hill: number;
  mountain: number;
  // m: the size of the hills' features; the mountains' are ten times it
  feature: number;
}

const OCTAVES = 6;

/** The height of the land at (x, z), metres; 0 throughout the flat middle. */
export type TerrainHeight = (x: number, z: number) => number;

export function terrainHeight(params: TerrainParams): TerrainHeight {
  const generator = mersenne(params.seed);
  const noise = createNoise2D(() => uniformFloat64(generator));
  const { flat, ramp, radius, hill, mountain, feature } = params;
  const mountainStart = flat + ramp * 4;
  return (x, z) => {
    const distance = Math.hypot(x, z);
    const rise = smoothstep(flat, flat + ramp, distance);
    if (rise === 0) return 0;
    const hills = hill * fbm(noise, x / feature, z / feature);
    const ridges = mountain * ridged(noise, x / (feature * 10) + 31.7, z / (feature * 10) - 17.3);
    return rise * hills + smoothstep(mountainStart, radius * 0.6, distance) * ridges;
  };
}

// Sum of octaves halving in size and in amplitude, in 0..1
function fbm(noise: NoiseFunction2D, x: number, z: number): number {
  let sum = 0;
  let amplitude = 0.5;
  let frequency = 1;
  for (let i = 0; i < OCTAVES; i++) {
    sum += amplitude * (noise(x * frequency, z * frequency) * 0.5 + 0.5);
    amplitude *= 0.5;
    frequency *= 2;
  }
  return sum / (1 - 0.5 ** OCTAVES);
}

// Sharp crests where the noise crosses zero, each octave weighted by the one before so the
// detail gathers on the crests, in 0..1
function ridged(noise: NoiseFunction2D, x: number, z: number): number {
  let sum = 0;
  let weight = 1;
  let amplitude = 0.5;
  let frequency = 1;
  let total = 0;
  for (let i = 0; i < OCTAVES; i++) {
    const crest = (1 - Math.abs(noise(x * frequency, z * frequency))) ** 2;
    sum += crest * weight * amplitude;
    total += amplitude;
    weight = Math.min(crest * 2, 1);
    amplitude *= 0.5;
    frequency *= 2.1;
  }
  return sum / total;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(Math.max((x - edge0) / (edge1 - edge0), 0), 1);
  return t * t * (3 - 2 * t);
}

// The glTF vertex layout (renderer pipeline/vertexLayouts createGltfVertexBufferLayout), floats
const GLTF_VERTEX_FLOATS = 26;
const SEGMENTS = 256;
const RINGS = 112;

// Linear albedo of what covers the land: grass by slope and height, rock where it is steep,
// snow on the high flats
const GRASS: [number, number, number] = [0.07, 0.11, 0.035];
const DRY_GRASS: [number, number, number] = [0.2, 0.17, 0.07];
const ROCK: [number, number, number] = [0.16, 0.15, 0.13];
const SNOW: [number, number, number] = [0.75, 0.78, 0.82];

/**
 * The land as one mesh: rings about the middle from `inner` out to the edge, spaced in
 * proportion to their radius (a cell is about as deep as it is wide everywhere, so the far land
 * has the detail it shows on screen), coloured per vertex by what covers it. Metres.
 */
export function createTerrainGeometry(
  params: TerrainParams,
  height: TerrainHeight,
  inner: number,
): GeometryData {
  const vertexCount = (SEGMENTS + 1) * (RINGS + 1);
  const vertices = new Float32Array(vertexCount * GLTF_VERTEX_FLOATS);
  const growth = Math.log(params.radius / inner) / RINGS;
  let top = 0;
  for (let ring = 0; ring <= RINGS; ring++) {
    const r = inner * Math.exp(growth * ring);
    // The normal from the slope across a cell's width
    const step = Math.max(r * ((2 * Math.PI) / SEGMENTS), 0.05);
    for (let s = 0; s <= SEGMENTS; s++) {
      const angle = (s / SEGMENTS) * 2 * Math.PI;
      const x = r * Math.cos(angle);
      const z = r * Math.sin(angle);
      const y = height(x, z);
      top = Math.max(top, y);
      const dx = (height(x + step, z) - height(x - step, z)) / (2 * step);
      const dz = (height(x, z + step) - height(x, z - step)) / (2 * step);
      const length = Math.hypot(dx, 1, dz);
      const ny = 1 / length;
      const color = cover(params, y, ny);
      // position, normal, uv0, uv1, color, joints (zero bits), weights, tangent
      vertices.set(
        [
          x,
          y,
          z,
          -dx / length,
          ny,
          -dz / length,
          x,
          z,
          x,
          z,
          color[0],
          color[1],
          color[2],
          1,
          0,
          0,
          0,
          0,
          1,
          0,
          0,
          0,
          1,
          0,
          0,
          1,
        ],
        (ring * (SEGMENTS + 1) + s) * GLTF_VERTEX_FLOATS,
      );
    }
  }
  const indices = new Uint32Array(SEGMENTS * RINGS * 6);
  for (let ring = 0; ring < RINGS; ring++) {
    for (let s = 0; s < SEGMENTS; s++) {
      const a = ring * (SEGMENTS + 1) + s;
      const b = a + 1;
      const c = a + SEGMENTS + 1;
      const d = c + 1;
      // Counter-clockwise seen from above: the angle turns from +x toward +z
      indices.set([a, b, c, b, d, c], (ring * SEGMENTS + s) * 6);
    }
  }
  return {
    vertices,
    indices,
    vertexCount,
    indexCount: indices.length,
    vertexFormat: 'gltf',
    primitiveType: 'triangle-list',
    bounds: { min: [-params.radius, 0, -params.radius], max: [params.radius, top, params.radius] },
    vertexAttributes: 0x01 | 0x02 | 0x04 | 0x40 | 0x08 | 0x10 | 0x80,
  };
}

function cover(params: TerrainParams, y: number, up: number): [number, number, number] {
  const dry = smoothstep(0, params.hill, y);
  const grass = mix(GRASS, DRY_GRASS, dry * 0.7);
  const rocky = mix(grass, ROCK, smoothstep(0.85, 0.65, up));
  const snowLine = params.mountain * 0.55;
  return mix(
    rocky,
    SNOW,
    smoothstep(snowLine, snowLine + params.mountain * 0.1, y) * smoothstep(0.6, 0.8, up),
  );
}

function mix(a: readonly number[], b: readonly number[], t: number): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export interface TerrainProps {
  label: string;
  params: TerrainParams;
  // m: where the mesh begins, under the edge of what covers the middle
  inner: number;
  // World units a metre, and the world height of the land's 0
  unit: number;
  groundY: number;
}

/**
 * The land as a scenery entity: one static batch shaded by the scene lighting, standing ground
 * for what walks on it. Its geometry is a function of its parameters, keyed by them.
 */
export function createTerrain(world: World, props: TerrainProps): Entity {
  const { params, inner, unit, groundY } = props;
  const geometryData = createTerrainGeometry(params, terrainHeight(params), inner);
  const material: GLTFMaterial = {
    materialType: 'gltf',
    materialKey: 'terrain',
    baseColorFactor: [1, 1, 1, 1],
    metallicFactor: 0,
    roughnessFactor: 0.95,
    emissiveFactor: [0, 0, 0],
    alphaMode: 'opaque',
    alphaCutoff: 0,
    doubleSided: false,
  };
  const placement = mat4.fromTranslation(mat4.create(), [0, groundY, 0]);
  mat4.scale(placement, placement, [unit, unit, unit]);
  return createSceneryPieces(world, {
    label: props.label,
    pieces: [
      {
        key: 'terrain',
        geometryId: `terrain:${Object.values(params).join(',')}:${inner}`,
        geometryData,
        material,
        matrices: [placement],
        ground: true,
      },
    ],
    assets: [],
  });
}
