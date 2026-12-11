import { Component } from '@ecs/core/ecs/Component';
import { Vec3 } from '@ecs/types/types';
import { mat3, mat4, quat } from 'gl-matrix';

const scratchRotation = quat.create();
const scratchMatrix: mat3 = new Float64Array(9);

interface Transform3DProps {
  position: Vec3;
  rotation?: Vec3; // Euler angles in radians [x, y, z]
  scale?: Vec3;
  rotationVelocity?: Vec3; // Angular velocity in radians per second [x, y, z]
  fixed?: boolean;
  /**
   * Whether this entity can be recycled (auto-removed by RecycleSystem)
   * Defaults to true. Obstacles and some static entities should set this to false.
   */
  recyclable?: boolean;
}

export class Transform3DComponent extends Component {
  static componentName = 'Transform3D';

  position: Vec3 = [0, 0, 0];
  rotation: Vec3 = [0, 0, 0]; // Euler angles in radians
  scale: Vec3 = [1, 1, 1];
  rotationVelocity: Vec3 = [0, 0, 0]; // Angular velocity in radians per second
  fixed: boolean;
  /**
   * Whether this entity can be recycled (auto-removed by RecycleSystem)
   * Defaults to true. Obstacles/static entities should set to false.
   */
  recyclable: boolean;
  // The world matrix of the frame position / rotation / scale are expressed in — a node of
  // another entity's skeleton (SocketSystem); absent, they are in world space
  parentMatrix: Float32Array | undefined = undefined;

  constructor(props: Transform3DProps) {
    super('Transform3D');
    this.position[0] = props.position[0];
    this.position[1] = props.position[1];
    this.position[2] = props.position[2];

    if (props.rotation) {
      this.rotation[0] = props.rotation[0];
      this.rotation[1] = props.rotation[1];
      this.rotation[2] = props.rotation[2];
    }

    if (props.scale) {
      this.scale[0] = props.scale[0];
      this.scale[1] = props.scale[1];
      this.scale[2] = props.scale[2];
    }

    if (props.rotationVelocity) {
      this.rotationVelocity[0] = props.rotationVelocity[0];
      this.rotationVelocity[1] = props.rotationVelocity[1];
      this.rotationVelocity[2] = props.rotationVelocity[2];
    }

    this.fixed = props.fixed ?? false;
    this.recyclable = props.recyclable ?? true; // default true
  }

  getPosition(): Vec3 {
    return this.position;
  }

  setPosition(position: Vec3): void {
    if (this.fixed) return;
    this.position[0] = position[0];
    this.position[1] = position[1];
    this.position[2] = position[2];
    // console.log('Transform3DComponent setPosition', JSON.stringify(this.position, null, 2));
  }

  move(dx: number, dy: number, dz: number): void {
    if (this.fixed) return;
    this.position[0] += dx;
    this.position[1] += dy;
    this.position[2] += dz;
  }

  getRotation(): Vec3 {
    return this.rotation;
  }

  setRotation(rotation: Vec3): void {
    if (this.fixed) return;
    this.rotation[0] = rotation[0];
    this.rotation[1] = rotation[1];
    this.rotation[2] = rotation[2];
    // console.log('Transform3DComponent setRotation', JSON.stringify(this.rotation, null, 2));
  }

  /**
   * Sets the rotation from a quaternion: the Euler angles getWorldMatrix turns back into it
   * (gl-matrix's default order, R = Rz · Ry · Rx).
   */
  setRotationQuat(rotation: quat): void {
    if (this.fixed) return;
    mat3.fromQuat(scratchMatrix, rotation);
    // Column-major: m[row + 3 · column]; y from atan2, as asin loses its precision near ±90°
    const cy = Math.hypot(scratchMatrix[0], scratchMatrix[1]);
    this.rotation[1] = Math.atan2(-scratchMatrix[2], cy);
    if (cy > 1e-6) {
      this.rotation[0] = Math.atan2(scratchMatrix[5], scratchMatrix[8]);
      this.rotation[2] = Math.atan2(scratchMatrix[1], scratchMatrix[0]);
    } else {
      // Gimbal lock: x and z turn about the same axis, so z takes it all
      this.rotation[0] = 0;
      this.rotation[2] = Math.atan2(-scratchMatrix[3], scratchMatrix[4]);
    }
  }

  rotate(dx: number, dy: number, dz: number): void {
    if (this.fixed) return;
    this.rotation[0] += dx;
    this.rotation[1] += dy;
    this.rotation[2] += dz;
  }

  getScale(): Vec3 {
    return this.scale;
  }

  setScale(scale: Vec3): void {
    if (this.fixed) return;
    this.scale[0] = scale[0];
    this.scale[1] = scale[1];
    this.scale[2] = scale[2];
  }

  scaleBy(factor: Vec3): void {
    if (this.fixed) return;
    this.scale[0] *= factor[0];
    this.scale[1] *= factor[1];
    this.scale[2] *= factor[2];
    console.log('Transform3DComponent scaleBy', JSON.stringify(this.scale, null, 2));
  }

  getRotationVelocity(): Vec3 {
    return this.rotationVelocity;
  }

  setRotationVelocity(velocity: Vec3): void {
    if (this.fixed) return;
    this.rotationVelocity[0] = velocity[0];
    this.rotationVelocity[1] = velocity[1];
    this.rotationVelocity[2] = velocity[2];
  }

  addRotationVelocity(delta: Vec3): void {
    if (this.fixed) return;
    this.rotationVelocity[0] += delta[0];
    this.rotationVelocity[1] += delta[1];
    this.rotationVelocity[2] += delta[2];
  }

  /** Writes the entity's world matrix into `out`: its TRS under parentMatrix. */
  getWorldMatrix<T extends mat4>(out: T): T {
    this.getLocalMatrix(out);
    if (this.parentMatrix) {
      mat4.multiply(out, this.parentMatrix, out);
    }
    return out;
  }

  /** Writes the entity's own TRS into `out`, the matrix below parentMatrix. */
  getLocalMatrix<T extends mat4>(out: T): T {
    mat4.fromRotationTranslationScale(
      out,
      quat.fromEuler(
        scratchRotation,
        (this.rotation[0] * 180) / Math.PI,
        (this.rotation[1] * 180) / Math.PI,
        (this.rotation[2] * 180) / Math.PI,
      ),
      this.position,
      this.scale,
    );
    return out;
  }

  reset(): void {
    super.reset();
    // use new array to avoid reference issues
    this.position = [0, 0, 0];
    this.rotation = [0, 0, 0];
    this.scale = [1, 1, 1];
    this.rotationVelocity = [0, 0, 0];
    this.fixed = false;
    this.recyclable = true;
    this.parentMatrix = undefined;
  }
}
