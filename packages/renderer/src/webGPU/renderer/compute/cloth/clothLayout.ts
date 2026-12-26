import type { ClothRig } from '@animation/cloth/cloth';
import type { ClothJob, ClothPalette } from '../../../../frame/types';

// The byte layouts of the cloth compute shaders' buffers (shaders/core/cloth_types.wgsl,
// collider_types.wgsl, palette_patch_types.wgsl), and the CPU packers that fill them

export const CLOTH_WORKGROUP = 256;
export const CLOTH_PATCH_WORKGROUP = 64;
export const PARTICLE_BYTES = 64;
export const CLOTH_BYTES = 64;
export const COLLIDER_BYTES = 48;
export const STATE_BYTES = 96;
export const STEP_BYTES = 112;
export const PATCH_BYTES = 80;
export const MATRIX_BYTES = 64;

// Steps of at most 1/90 s (the stiffnesses' reference rate); a long frame takes at most this
// many, each longer
const MAX_SUBSTEPS = 4;
const STEP_RATE = 90;

/** The rig's static buffers. */
export interface PackedClothRig {
  particles: ArrayBuffer;
  indices: Uint32Array; // levels, children, the chains' collider lists (clothIndexOffsets)
  cloths: ArrayBuffer;
  slack: Float32Array; // ClothRig.colliderSlack
}

const colliderTotal = (rig: ClothRig) =>
  rig.cloths.reduce((sum, cloth) => sum + cloth.colliders.length, 0);

/** Where `indices` keeps each list, and how many levels and link groups it holds. */
export function clothIndexOffsets(rig: ClothRig) {
  const childrenOffset = rig.levels.length;
  return {
    levelCount: rig.levels.length - 1,
    childrenOffset,
    collidersOffset: childrenOffset + rig.children.length,
    linksOffset: childrenOffset + rig.children.length + colliderTotal(rig),
    linkGroupsOffset: childrenOffset + rig.children.length + colliderTotal(rig) + rig.links.length,
    linkGroupCount: rig.linkGroups.length - 1,
  };
}

export function packClothRig(rig: ClothRig): PackedClothRig {
  const n = rig.particleCount;
  const particles = new ArrayBuffer(Math.max(1, n) * PARTICLE_BYTES);
  const pi = new Int32Array(particles);
  const pu = new Uint32Array(particles);
  const pf = new Float32Array(particles);
  for (let i = 0; i < n; i++) {
    const o = i * (PARTICLE_BYTES / 4);
    pi[o] = rig.parent[i];
    pu[o + 1] = rig.cloth[i];
    pu[o + 2] = rig.childStart[i];
    pu[o + 3] = rig.childCount[i];
    pf[o + 4] = rig.radius[i];
    pf[o + 5] = rig.gravity[i];
    pf[o + 6] = rig.drag[i];
    pf[o + 7] = rig.restore[i];
    pf[o + 8] = rig.clampAngle[i];
    pf[o + 9] = rig.worldMove[i];
    pf[o + 10] = rig.worldRotation[i];
    pf[o + 11] = rig.stiffness[i];
    pu[o + 12] = rig.slackStart[i];
    // Parents come first, so a parent's root is already written
    pu[o + 13] = rig.parent[i] < 0 ? i : pu[rig.parent[i] * (PARTICLE_BYTES / 4) + 13];
  }

  const { childrenOffset, collidersOffset, linksOffset, linkGroupsOffset } = clothIndexOffsets(rig);
  const indices = new Uint32Array(Math.max(1, linkGroupsOffset + rig.linkGroups.length));
  indices.set(rig.levels, 0);
  indices.set(rig.children, childrenOffset);
  indices.set(rig.links, linksOffset);
  indices.set(rig.linkGroups, linkGroupsOffset);

  const cloths = new ArrayBuffer(Math.max(1, rig.cloths.length) * CLOTH_BYTES);
  const cf = new Float32Array(cloths);
  const cu = new Uint32Array(cloths);
  let colliderStart = 0;
  rig.cloths.forEach((cloth, c) => {
    const o = c * (CLOTH_BYTES / 4);
    cf.set(cloth.gravityDirection, o);
    cf[o + 3] = cloth.maxVelocity === Infinity ? 3.4e38 : cloth.maxVelocity;
    cf[o + 4] = cloth.maxMoveSpeed;
    cf[o + 5] = cloth.maxRotationSpeed;
    cf[o + 6] = cloth.clampMin;
    cf[o + 7] = cloth.clampMax === Infinity ? 3.4e38 : cloth.clampMax;
    cf[o + 8] = cloth.friction;
    cf[o + 9] = cloth.blendWeight;
    cu[o + 10] = colliderStart;
    cu[o + 11] = cloth.colliders.length;
    cu[o + 12] = cloth.averageRotation ? 1 : 0;
    cf[o + 13] = cloth.windInfluence;
    cf[o + 14] = cloth.windRandomScale;
    cf[o + 15] = cloth.windSynchronization;
    indices.set(cloth.colliders, collidersOffset + colliderStart);
    colliderStart += cloth.colliders.length;
  });

  const slack = rig.colliderSlack.length > 0 ? rig.colliderSlack : new Float32Array(1);
  return { particles, indices, cloths, slack };
}

/**
 * The frame's colliders: the job's model-space shapes with the rig's shape codes, this frame's
 * then last frame's (2 × count records).
 */
export function packClothColliders(job: ClothJob, out: ArrayBuffer): void {
  const { rig } = job;
  const f = new Float32Array(out);
  const u = new Uint32Array(out);
  const count = rig.colliders.count;
  [job.colliders, job.previousColliders].forEach((shapes, frame) => {
    for (let c = 0; c < count; c++) {
      const o = (frame * count + c) * (COLLIDER_BYTES / 4);
      f.set(shapes.subarray(c * 8, c * 8 + 8), o);
      u[o + 8] = rig.colliders.shape[c];
    }
  });
}

/** None where no time passes: a substep derives velocities by its length. */
export function clothSubsteps(dt: number): number {
  if (dt <= 0) return 0;
  return Math.min(MAX_SUBSTEPS, Math.max(1, Math.ceil(dt * STEP_RATE - 1e-6)));
}

export function packClothStep(job: ClothJob, out: ArrayBuffer): void {
  const f = new Float32Array(out);
  const u = new Uint32Array(out);
  const offsets = clothIndexOffsets(job.rig);
  f.set(job.inertiaRotation, 0);
  f.set(job.inertiaTranslation, 4);
  f[7] = job.dt;
  f.set(job.worldToModel, 8);
  u[12] = job.rig.particleCount;
  u[13] = offsets.levelCount;
  u[14] = clothSubsteps(job.dt);
  u[15] = job.reset ? 1 : 0;
  u[17] = offsets.childrenOffset;
  u[18] = offsets.collidersOffset;
  u[19] = job.rig.colliders.count;
  f.set(job.wind, 20);
  f[24] = job.swingDamping;
  u[25] = offsets.linksOffset;
  u[26] = offsets.linkGroupsOffset;
  u[27] = offsets.linkGroupCount;
}

export const PATCH_STEP_BYTES = 16;

export function clothPatchCount(palette: ClothPalette): number {
  return palette.entries.length / 2;
}

/** The patch list of `palette`, and its uniform (the count). */
export function packClothPatches(palette: ClothPalette): {
  patches: ArrayBuffer;
  step: ArrayBuffer;
} {
  const count = clothPatchCount(palette);
  const patches = new ArrayBuffer(Math.max(1, count) * PATCH_BYTES);
  const u = new Uint32Array(patches);
  const f = new Float32Array(patches);
  for (let i = 0; i < count; i++) {
    const o = i * (PATCH_BYTES / 4);
    u[o] = palette.entries[i * 2];
    u[o + 1] = palette.entries[i * 2 + 1];
    f.set(palette.inverseBinds.subarray(i * 16, i * 16 + 16), o + 4);
  }
  const step = new ArrayBuffer(PATCH_STEP_BYTES);
  new Uint32Array(step)[0] = count;
  return { patches, step };
}
