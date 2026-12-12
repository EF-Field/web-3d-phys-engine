import type { ParticleEffectResources, ParticleShapeMesh } from '@renderer/assets/vfx/resources';
import type { VfxShape } from '@renderer/assets/vfx/types';
import { unityGammaToLinear } from '@renderer/math/color';
import { mat3, mat4, quat, vec3 } from 'gl-matrix';
import { Salt } from './random';

/**
 * The Shape module: where a particle is born and which way it starts moving, in the system's
 * space. Shapes are generated in Unity's shape space (cone and box emit along +Z, circle and
 * donut lie in XY, edge runs along X and emits along +Y), mirrored into the engine frame by
 * negating x (the cook's position rule), then placed by the shape's own transform — which the
 * cook already converted, so mirror-then-transform equals Unity's transform-then-mirror.
 */

export type ShapeTexture = NonNullable<ParticleEffectResources['shapeTextures']>[string];

/** A system's shape, with its transform, triangle area CDF, and emission texture resolved once. */
export interface ResolvedShape {
  shape: VfxShape;
  matrix: mat4;
  dirMatrix: mat3;
  rotation: quat;
  mesh: ParticleShapeMesh | undefined;
  triCdf: Float32Array | undefined;
  texture: ShapeTexture | undefined;
}

function buildTriangleCdf(mesh: ParticleShapeMesh | undefined): Float32Array | undefined {
  if (!mesh) return undefined;
  const pos = mesh.positions;
  const vertexCount = Math.floor(pos.length / 3);
  const idx = mesh.indices;
  const triCount = Math.floor((idx ? idx.length : vertexCount) / 3);
  if (triCount <= 0) return undefined;
  const cdf = new Float32Array(triCount);
  let total = 0;
  for (let t = 0; t < triCount; t++) {
    const t3 = t * 3;
    const a = (idx ? idx[t3] : t3) * 3;
    const b = (idx ? idx[t3 + 1] : t3 + 1) * 3;
    const c = (idx ? idx[t3 + 2] : t3 + 2) * 3;
    const abx = pos[b] - pos[a];
    const aby = pos[b + 1] - pos[a + 1];
    const abz = pos[b + 2] - pos[a + 2];
    const acx = pos[c] - pos[a];
    const acy = pos[c + 1] - pos[a + 1];
    const acz = pos[c + 2] - pos[a + 2];
    const cx = aby * acz - abz * acy;
    const cy = abz * acx - abx * acz;
    const cz = abx * acy - aby * acx;
    total += Math.hypot(cx, cy, cz);
    cdf[t] = total;
  }
  if (!(total > 0)) return undefined;
  for (let t = 0; t < triCount; t++) cdf[t] /= total;
  cdf[triCount - 1] = 1;
  return cdf;
}

export function resolveShape(
  shape: VfxShape,
  mesh: ParticleShapeMesh | undefined,
  texture?: ShapeTexture,
): ResolvedShape {
  const rotation = quat.fromValues(...shape.rotation);
  quat.normalize(rotation, rotation);
  const matrix = mat4.fromRotationTranslationScale(
    mat4.create(),
    rotation,
    shape.position,
    shape.scale,
  );
  // Upper 3x3 includes shape.scale signs so negative scale mirrors emitted direction vectors
  const dirMatrix = mat3.fromMat4(mat3.create(), matrix);
  const triCdf = shape.type === 'mesh' ? buildTriangleCdf(mesh) : undefined;
  return { shape, matrix, dirMatrix, rotation, mesh, triCdf, texture };
}

const TAU = Math.PI * 2;
const p = vec3.create();
const d = vec3.create();
const edge1 = vec3.create();
const edge2 = vec3.create();
const texScratch = new Float32Array(4);
const meshColor = new Float32Array([1, 1, 1, 1]);
const overrideMatrix = mat4.create();
const overrideDirMatrix = mat3.create();
const overrideScaleVec = vec3.create();

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function snapSpread(u: number, spread: number): number {
  if (!(spread > 0)) return u;
  return Math.floor(u / spread) * spread;
}

function modeFraction(
  mode: 'random' | 'loop' | 'pingPong' | 'burstSpread' | undefined,
  randomU: number,
  index: number,
  count: number,
  phase: number,
  spread: number,
): number {
  let u: number;
  switch (mode) {
    case 'loop':
      u = phase - Math.floor(phase);
      break;
    case 'pingPong': {
      const f = phase - 2 * Math.floor(phase / 2);
      u = f < 1 ? f : 2 - f;
      break;
    }
    case 'burstSpread':
      u = count > 0 ? index / count : 0;
      break;
    default:
      u = randomU;
      break;
  }
  return snapSpread(u, spread);
}

function radiusIn(radius: number, thickness: number, u: number, dims: number): number {
  const inner = radius * (1 - clamp01(thickness));
  const a = Math.pow(inner, dims);
  return Math.pow(a + u * (Math.pow(radius, dims) - a), 1 / dims);
}

function arcAngle(
  shape: VfxShape,
  randoms: Float32Array,
  base: number,
  index: number,
  count: number,
  time: number,
): number {
  return (
    shape.arc *
    modeFraction(
      shape.arcMode,
      randoms[base + Salt.ShapeA],
      index,
      count,
      time,
      shape.arcSpread ?? 0,
    )
  );
}

function radiusFraction(
  shape: VfxShape,
  randomU: number,
  index: number,
  count: number,
  radiusPhase: number,
): number {
  return modeFraction(
    shape.radiusMode,
    randomU,
    index,
    count,
    radiusPhase,
    shape.radiusSpread ?? 0,
  );
}

function randomUnit(out: vec3, u: number, v: number): vec3 {
  const z = 2 * u - 1;
  const s = Math.sqrt(Math.max(0, 1 - z * z));
  const phi = TAU * v;
  return vec3.set(out, s * Math.cos(phi), s * Math.sin(phi), z);
}

function pickTriangle(triCdf: Float32Array | undefined, triCount: number, u: number): number {
  if (!triCdf || triCdf.length !== triCount) {
    return Math.min(Math.floor(u * triCount), triCount - 1);
  }
  let lo = 0;
  let hi = triCount - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (triCdf[mid] < u) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function sampleMesh(
  mesh: ParticleShapeMesh,
  triCdf: Float32Array | undefined,
  shape: VfxShape,
  randoms: Float32Array,
  base: number,
): void {
  meshColor[0] = meshColor[1] = meshColor[2] = meshColor[3] = 1;
  const pos = mesh.positions;
  const norms = mesh.normals;
  const cols = shape.useMeshColors ? mesh.colors : undefined;
  const vertexCount = Math.floor(pos.length / 3);
  if (vertexCount === 0) {
    vec3.set(p, 0, 0, 0);
    randomUnit(d, randoms[base + Salt.ShapeA], randoms[base + Salt.ShapeB]);
    return;
  }
  const idx = mesh.indices;
  const triCount = Math.floor((idx ? idx.length : vertexCount) / 3);
  if (shape.meshEmitFrom === 'vertex' || triCount === 0) {
    const vi = Math.min(Math.floor(randoms[base + Salt.ShapeA] * vertexCount), vertexCount - 1);
    const v3 = vi * 3;
    vec3.set(p, pos[v3], pos[v3 + 1], pos[v3 + 2]);
    if (norms && norms.length >= v3 + 3) {
      vec3.set(d, norms[v3], norms[v3 + 1], norms[v3 + 2]);
    } else {
      vec3.copy(d, p);
    }
    if (vec3.length(d) < 1e-6) vec3.set(d, 0, 0, 1);
    vec3.normalize(d, d);
    if (cols && cols.length >= vi * 4 + 4) {
      const c4 = vi * 4;
      meshColor[0] = cols[c4];
      meshColor[1] = cols[c4 + 1];
      meshColor[2] = cols[c4 + 2];
      meshColor[3] = cols[c4 + 3];
    }
    return;
  }

  const tri = pickTriangle(triCdf, triCount, randoms[base + Salt.ShapeA]);
  const t3 = tri * 3;
  const va = idx ? idx[t3] : t3;
  const vb = idx ? idx[t3 + 1] : t3 + 1;
  const vc = idx ? idx[t3 + 2] : t3 + 2;
  const a = va * 3;
  const b = vb * 3;
  const c = vc * 3;
  let u = randoms[base + Salt.ShapeB];
  let v = randoms[base + Salt.ShapeC];
  let w0 = 0;
  let w1 = 0;
  let w2 = 0;
  let vi0 = va;
  let vi1 = vb;
  let edgeT = u;

  if (shape.meshEmitFrom === 'edge') {
    const e = Math.min(Math.floor(v * 3), 2);
    vi0 = e === 0 ? va : e === 1 ? vb : vc;
    vi1 = e === 0 ? vb : e === 1 ? vc : va;
    const i0 = vi0 * 3;
    const i1 = vi1 * 3;
    edgeT = u;
    vec3.lerp(
      p,
      vec3.set(edge1, pos[i0], pos[i0 + 1], pos[i0 + 2]),
      vec3.set(edge2, pos[i1], pos[i1 + 1], pos[i1 + 2]),
      edgeT,
    );
    if (norms && norms.length > Math.max(i0, i1) + 2) {
      vec3.lerp(
        d,
        vec3.set(edge1, norms[i0], norms[i0 + 1], norms[i0 + 2]),
        vec3.set(edge2, norms[i1], norms[i1 + 1], norms[i1 + 2]),
        edgeT,
      );
    } else {
      vec3.set(edge1, pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]);
      vec3.set(edge2, pos[c] - pos[a], pos[c + 1] - pos[a + 1], pos[c + 2] - pos[a + 2]);
      vec3.cross(d, edge1, edge2);
    }
    if (cols && cols.length > Math.max(vi0, vi1) * 4 + 3) {
      const c0 = vi0 * 4;
      const c1 = vi1 * 4;
      for (let ch = 0; ch < 4; ch++)
        meshColor[ch] = cols[c0 + ch] + (cols[c1 + ch] - cols[c0 + ch]) * edgeT;
    }
  } else {
    if (u + v > 1) {
      u = 1 - u;
      v = 1 - v;
    }
    w1 = u;
    w2 = v;
    w0 = 1 - u - v;
    for (let k = 0; k < 3; k++) {
      p[k] = pos[a + k] * w0 + pos[b + k] * w1 + pos[c + k] * w2;
    }
    if (norms && norms.length > Math.max(a, b, c) + 2) {
      for (let k = 0; k < 3; k++) {
        d[k] = norms[a + k] * w0 + norms[b + k] * w1 + norms[c + k] * w2;
      }
    } else {
      vec3.set(edge1, pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]);
      vec3.set(edge2, pos[c] - pos[a], pos[c + 1] - pos[a + 1], pos[c + 2] - pos[a + 2]);
      vec3.cross(d, edge1, edge2);
    }
    if (cols && cols.length > Math.max(va, vb, vc) * 4 + 3) {
      const c0 = va * 4;
      const c1 = vb * 4;
      const c2 = vc * 4;
      for (let ch = 0; ch < 4; ch++) {
        meshColor[ch] = cols[c0 + ch] * w0 + cols[c1 + ch] * w1 + cols[c2 + ch] * w2;
      }
    }
  }
  if (vec3.length(d) < 1e-12) vec3.set(d, 0, 0, 1);
  vec3.normalize(d, d);
}

function readTexel(
  tex: ShapeTexture,
  x: number,
  y: number,
  out: Float32Array,
  weight: number,
  add: boolean,
): void {
  const xi = Math.max(0, Math.min(tex.width - 1, x));
  const yi = Math.max(0, Math.min(tex.height - 1, y));
  const o = (yi * tex.width + xi) * 4;
  for (let c = 0; c < 4; c++) {
    const v = (tex.data[o + c] / 255) * weight;
    out[c] = add ? out[c] + v : v;
  }
}

function sampleShapeTexture(
  shape: VfxShape,
  tex: ShapeTexture,
  preMirrorX: number,
  preMirrorY: number,
  outRgba: Float32Array,
): boolean {
  let u = 0.5;
  let v = 0.5;
  switch (shape.type) {
    case 'rectangle':
    case 'box':
    case 'boxShell':
    case 'boxEdge':
      u = preMirrorX + 0.5;
      v = preMirrorY + 0.5;
      break;
    case 'edge': {
      const r = shape.radius !== 0 ? shape.radius : 1;
      u = 0.5 + 0.5 * (preMirrorX / r);
      v = 0.5;
      break;
    }
    default: {
      const r = shape.radius !== 0 ? shape.radius : 1;
      u = 0.5 + 0.5 * (preMirrorX / r);
      v = 0.5 + 0.5 * (preMirrorY / r);
      break;
    }
  }
  const fx = clamp01(u) * (tex.width - 1);
  const fy = (1 - clamp01(v)) * (tex.height - 1);
  if (shape.textureBilinearFiltering) {
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    readTexel(tex, x0, y0, outRgba, (1 - tx) * (1 - ty), false);
    readTexel(tex, x0 + 1, y0, outRgba, tx * (1 - ty), true);
    readTexel(tex, x0, y0 + 1, outRgba, (1 - tx) * ty, true);
    readTexel(tex, x0 + 1, y0 + 1, outRgba, tx * ty, true);
  } else {
    readTexel(tex, Math.round(fx), Math.round(fy), outRgba, 1, false);
  }

  const clipCh = Math.max(0, Math.min(3, shape.textureClipChannel ?? 3));
  const thresh = shape.textureClipThreshold ?? 0;
  return !(thresh > 0 && outRgba[clipCh] < thresh);
}

/**
 * Writes the birth position (`out[0..2]`), start direction (`out[3..5]`), and optionally mesh/texture
 * emission color multiplier (`out[6..9]`, when `out.length >= 10`) of one particle in the system's
 * space. Returns `false` when rejected by `shape.texture` clip threshold.
 */
export function sampleShape(
  resolved: ResolvedShape | undefined,
  randoms: Float32Array,
  base: number,
  index: number,
  count: number,
  arcTime: number,
  radiusPhase: number,
  out: Float32Array,
  radiusOverride = Number.NaN,
  scaleOverride?: readonly [number, number, number],
): boolean {
  if (out.length >= 10) {
    out[6] = 1;
    out[7] = 1;
    out[8] = 1;
    out[9] = 1;
  }
  if (!resolved) {
    out[0] = out[1] = out[2] = 0;
    out[3] = 0;
    out[4] = 0;
    out[5] = 1;
    return true;
  }
  const shape = resolved.shape;
  const radius = Number.isNaN(radiusOverride) ? shape.radius : radiusOverride;
  const ub = randoms[base + Salt.ShapeB];
  const uc = randoms[base + Salt.ShapeC];
  const ud = randoms[base + Salt.ShapeD];
  const ru = radiusFraction(shape, ub, index, count, radiusPhase);
  let mirrored = true;
  meshColor[0] = meshColor[1] = meshColor[2] = meshColor[3] = 1;

  switch (shape.type) {
    case 'sphere':
    case 'hemisphere': {
      randomUnit(d, ub, uc);
      if (shape.type === 'hemisphere') d[2] = Math.abs(d[2]);
      vec3.scale(p, d, radiusIn(radius, shape.radiusThickness, ud, 3));
      break;
    }
    case 'cone':
    case 'coneVolume': {
      const theta = arcAngle(shape, randoms, base, index, count, arcTime);
      const r = radiusIn(radius, shape.radiusThickness, ru, 2);
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      vec3.set(p, r * c, r * s, 0);
      // Unity frustum spread: tan(spread) = (r / R) * tan(angle)
      const angleClamped = Math.min(Math.max(shape.angle, 0), Math.PI * 0.4999);
      const spread = radius > 0 ? Math.atan((r / radius) * Math.tan(angleClamped)) : 0;
      vec3.set(d, c * Math.sin(spread), s * Math.sin(spread), Math.cos(spread));
      if (shape.type === 'coneVolume') vec3.scaleAndAdd(p, p, d, shape.length * uc);
      break;
    }
    case 'box':
      vec3.set(p, ub - 0.5, uc - 0.5, ud - 0.5);
      vec3.set(d, 0, 0, 1);
      break;
    case 'boxShell': {
      const face = Math.min(Math.floor(randoms[base + Salt.ShapeA] * 6), 5);
      const axis = face >> 1;
      vec3.set(p, ub - 0.5, uc - 0.5, ud - 0.5);
      p[axis] = face & 1 ? 0.5 : -0.5;
      vec3.set(d, 0, 0, 1);
      break;
    }
    case 'boxEdge': {
      const edge = Math.min(Math.floor(randoms[base + Salt.ShapeA] * 12), 11);
      const axis = edge >> 2;
      const a1 = (axis + 1) % 3;
      const a2 = (axis + 2) % 3;
      p[axis] = ub - 0.5;
      p[a1] = edge & 1 ? 0.5 : -0.5;
      p[a2] = edge & 2 ? 0.5 : -0.5;
      vec3.set(d, 0, 0, 1);
      break;
    }
    case 'circle': {
      const theta = arcAngle(shape, randoms, base, index, count, arcTime);
      const r = radiusIn(radius, shape.radiusThickness, ru, 2);
      vec3.set(d, Math.cos(theta), Math.sin(theta), 0);
      vec3.scale(p, d, r);
      break;
    }
    case 'edge': {
      const f = shape.radiusMode
        ? ru
        : shape.arcMode === 'random'
          ? ub
          : arcAngle(shape, randoms, base, index, count, arcTime) / TAU;
      vec3.set(p, (2 * f - 1) * radius, 0, 0);
      vec3.set(d, 0, 1, 0);
      break;
    }
    case 'rectangle':
      vec3.set(p, ub - 0.5, uc - 0.5, 0);
      vec3.set(d, 0, 0, 1);
      break;
    case 'donut': {
      const theta = arcAngle(shape, randoms, base, index, count, arcTime);
      const rx = Math.cos(theta);
      const ry = Math.sin(theta);
      const phi = TAU * ub;
      const tube = radiusIn(shape.donutRadius, shape.radiusThickness, uc, 2);
      const cp = Math.cos(phi);
      const sp = Math.sin(phi);
      vec3.set(d, rx * cp, ry * cp, sp);
      vec3.set(p, rx * radius, ry * radius, 0);
      vec3.scaleAndAdd(p, p, d, tube);
      break;
    }
    case 'mesh':
      if (resolved.mesh) {
        sampleMesh(resolved.mesh, resolved.triCdf, shape, randoms, base);
        mirrored = false;
      } else {
        // Without the mesh's vertex data: a point source at the shape origin
        vec3.set(p, 0, 0, 0);
        randomUnit(d, ub, uc);
      }
      break;
  }

  let kept = true;
  if (resolved.texture) {
    kept = sampleShapeTexture(shape, resolved.texture, p[0], p[1], texScratch);
    if (out.length >= 10) {
      if (shape.textureColorAffectsParticles !== false) {
        out[6] *= unityGammaToLinear(texScratch[0]);
        out[7] *= unityGammaToLinear(texScratch[1]);
        out[8] *= unityGammaToLinear(texScratch[2]);
      }
      if (shape.textureAlphaAffectsParticles !== false) {
        out[9] *= texScratch[3];
      }
      if (!kept) out[9] = 0;
    }
  }
  if (out.length >= 10) {
    out[6] *= meshColor[0];
    out[7] *= meshColor[1];
    out[8] *= meshColor[2];
    out[9] *= meshColor[3];
  }

  if (mirrored) {
    p[0] = -p[0];
    d[0] = -d[0];
  }

  if (shape.sphericalDirection > 0 && vec3.length(p) > 1e-6) {
    vec3.lerp(d, d, vec3.normalize(edge1, p), shape.sphericalDirection);
  }
  if (shape.randomDirection > 0) {
    const u = randoms[base + Salt.ShapeDirA];
    const v = randoms[base + Salt.ShapeDirB];
    vec3.lerp(d, d, randomUnit(edge1, u, v), shape.randomDirection);
  }
  if (vec3.length(d) < 1e-6) vec3.set(d, 0, 0, 1);
  vec3.normalize(d, d);
  if (shape.randomPosition > 0) {
    const u = randoms[base + Salt.ShapePosA];
    const v = randoms[base + Salt.ShapePosB];
    const w = Math.cbrt(randoms[base + Salt.ShapePosC]) * shape.randomPosition;
    vec3.scaleAndAdd(p, p, randomUnit(edge1, u, v), w);
  }

  const hasScaleOverride =
    scaleOverride !== undefined &&
    (!Number.isNaN(scaleOverride[0]) ||
      !Number.isNaN(scaleOverride[1]) ||
      !Number.isNaN(scaleOverride[2]));
  let shapeMat = resolved.matrix;
  let shapeDirMat = resolved.dirMatrix;
  if (hasScaleOverride) {
    vec3.set(
      overrideScaleVec,
      Number.isNaN(scaleOverride[0]) ? shape.scale[0] : scaleOverride[0],
      Number.isNaN(scaleOverride[1]) ? shape.scale[1] : scaleOverride[1],
      Number.isNaN(scaleOverride[2]) ? shape.scale[2] : scaleOverride[2],
    );
    mat4.fromRotationTranslationScale(
      overrideMatrix,
      resolved.rotation,
      shape.position,
      overrideScaleVec,
    );
    mat3.fromMat4(overrideDirMatrix, overrideMatrix);
    shapeMat = overrideMatrix;
    shapeDirMat = overrideDirMatrix;
  }
  vec3.transformMat4(p, p, shapeMat);
  // Transform direction by the 3x3 upper-left matrix (not just rotation) so negative shape.scale
  // properly mirrors direction vectors as Unity's ShapeModule does.
  vec3.transformMat3(d, d, shapeDirMat);
  if (vec3.length(d) < 1e-6) vec3.set(d, 0, 0, 1);
  vec3.normalize(d, d);
  out[0] = p[0];
  out[1] = p[1];
  out[2] = p[2];
  out[3] = d[0];
  out[4] = d[1];
  out[5] = d[2];
  return kept;
}
