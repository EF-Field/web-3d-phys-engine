import { mat3, mat4, quat, vec3 } from 'gl-matrix';

const axis = vec3.create();
const basis = mat3.create();

/**
 * The rotation of a translation · rotation · scale matrix, normalized. gl-matrix's
 * mat4.getRotation divides each row by the scale instead of each axis, so it is right only for
 * a uniform scale. A mirrored matrix has its x axis turned back.
 */
export function matrixRotation(out: quat, m: mat4): quat {
  const flip = mat4.determinant(m) < 0 ? -1 : 1;
  for (let i = 0; i < 3; i++) {
    vec3.normalize(axis, vec3.set(axis, m[i * 4], m[i * 4 + 1], m[i * 4 + 2]));
    const sign = i === 0 ? flip : 1;
    for (let k = 0; k < 3; k++) basis[i * 3 + k] = axis[k] * sign;
  }
  return quat.normalize(out, quat.fromMat3(out, basis));
}
