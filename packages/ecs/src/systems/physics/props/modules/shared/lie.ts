import { quat, vec3 } from 'gl-matrix';
import type { Vec3 } from '../../../../../types/types';

const UP: Vec3 = [0, 1, 0];
const DOWN: Vec3 = [0, -1, 0];
// Radians: the most a plate lying on others leans
const LEAN = 0.3;

const normal = vec3.create();
const axis = vec3.create();
const turn = quat.create();

/** Lays a plate turned as `q` flat, face up or down, whichever it is nearer, but for a lean. */
export function layFlat(q: quat, random: () => number): void {
  vec3.transformQuat(normal, UP, q);
  quat.rotationTo(turn, normal, normal[1] >= 0 ? UP : DOWN);
  quat.multiply(q, turn, q);
  vec3.set(axis, random() - 0.5, 0, random() - 0.5);
  quat.setAxisAngle(turn, vec3.normalize(axis, axis), LEAN * random());
  quat.multiply(q, turn, q);
}
