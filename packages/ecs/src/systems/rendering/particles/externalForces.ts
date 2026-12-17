import { Physics } from '@physics';
import type { VfxForceField } from '@renderer/assets/vfx/types';
import { mat3, mat4, vec3 } from 'gl-matrix';

/** Active `ParticleSystemForceField` evaluated for one simulation step in metre space. */
export interface ActiveForceField {
  def: VfxForceField;
  worldMatrix: mat4;
  invWorld: mat4;
  rotWorld: mat3;
}

const pLocal = vec3.create();
const vLocal = vec3.create();
const forceLocal = vec3.create();
const forceWorld = vec3.create();
const invRot = mat3.create();
const windScratch = vec3.create();

function insideForceField(def: VfxForceField, lx: number, ly: number, lz: number): boolean {
  const start = Math.max(0, def.startRange);
  const end = def.endRange;
  if (end <= 0 || end <= start) return false;
  switch (def.shape) {
    case 'sphere': {
      const d = Math.hypot(lx, ly, lz);
      return d >= start && d <= end;
    }
    case 'hemisphere': {
      if (lz < 0) return false;
      const d = Math.hypot(lx, ly, lz);
      return d >= start && d <= end;
    }
    case 'cylinder': {
      if (Math.abs(lz) > end) return false;
      const r = Math.hypot(lx, ly);
      return r >= start && r <= end;
    }
    case 'box': {
      const m = Math.max(Math.abs(lx), Math.abs(ly), Math.abs(lz));
      return m >= start && m <= end;
    }
  }
}

/**
 * Sums world-space acceleration (`outAccel`) and multiplicative drag damping (return value in
 * `[0, 1]`) for one particle from active `ParticleSystemForceField`s and `HGWindMotor`s.
 */
export function evaluateExternalForces(
  pWorld: vec3,
  vWorld: vec3,
  particleSize: number,
  multiplier: number,
  dt: number,
  forceFields: readonly ActiveForceField[] | undefined,
  windMotors: readonly Physics.Wind.PlacedMotor[] | undefined,
  outAccel: vec3,
): number {
  vec3.set(outAccel, 0, 0, 0);
  if (multiplier === 0) return 1;
  let velScale = 1;

  if (forceFields) {
    for (let f = 0; f < forceFields.length; f++) {
      const ff = forceFields[f];
      const def = ff.def;
      vec3.transformMat4(pLocal, pWorld, ff.invWorld);
      const lx = pLocal[0];
      const ly = pLocal[1];
      const lz = pLocal[2];
      if (!insideForceField(def, lx, ly, lz)) continue;

      let ax = def.directionForce[0];
      let ay = def.directionForce[1];
      let az = def.directionForce[2];

      if (def.gravity !== 0) {
        const d = Math.hypot(lx, ly, lz);
        if (d > 1e-6) {
          const tx = -lx / d;
          const ty = -ly / d;
          const tz = -lz / d;
          ax += tx * def.gravity;
          ay += ty * def.gravity;
          az += tz * def.gravity;
          if (def.gravityFocus > 0 && def.gravity > 0) {
            mat3.transpose(invRot, ff.rotWorld);
            vec3.transformMat3(vLocal, vWorld, invRot);
            const vDot = vLocal[0] * tx + vLocal[1] * ty + vLocal[2] * tz;
            const focusK = Math.min(Math.max(def.gravityFocus, 0), 1) * Math.min(def.gravity, 10);
            ax -= (vLocal[0] - tx * vDot) * focusK;
            ay -= (vLocal[1] - ty * vDot) * focusK;
            az -= (vLocal[2] - tz * vDot) * focusK;
          }
        }
      }

      if (def.rotationSpeed !== 0 || def.rotationAttraction !== 0) {
        const r = Math.hypot(lx, ly);
        if (r > 1e-6) {
          const invR = 1 / r;
          ax += -ly * invR * def.rotationSpeed - lx * invR * def.rotationAttraction;
          ay += lx * invR * def.rotationSpeed - ly * invR * def.rotationAttraction;
        }
      }

      vec3.set(forceLocal, ax, ay, az);
      vec3.transformMat3(forceWorld, forceLocal, ff.rotWorld);
      vec3.scaleAndAdd(outAccel, outAccel, forceWorld, multiplier);

      if (def.drag !== 0) {
        let drag = def.drag * multiplier;
        if (def.multiplyDragByParticleSize) drag *= particleSize * particleSize;
        if (def.multiplyDragByParticleVelocity) drag *= vec3.length(vWorld);
        velScale *= Math.max(0, 1 - drag * dt);
      }
    }
  }

  if (windMotors && windMotors.length > 0) {
    vec3.set(windScratch, 0, 0, 0);
    const point: Physics.Vec3 = [pWorld[0], pWorld[1], pWorld[2]];
    for (let m = 0; m < windMotors.length; m++) {
      Physics.Wind.addVelocity(windScratch, windMotors[m], point);
    }
    vec3.scaleAndAdd(outAccel, outAccel, windScratch, multiplier);
  }

  return velScale;
}
