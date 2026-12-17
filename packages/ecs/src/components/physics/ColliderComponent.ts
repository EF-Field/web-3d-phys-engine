import { Component } from '@ecs/core/ecs/Component';
import { Point, RectArea, Vec3 } from '@ecs/types/types';
import type { CollisionBody } from '../../systems/physics/collisionBody';
import { TransformComponent } from './TransformComponent';

export interface Collider2DProps {
  type: 'circle' | 'rect' | 'laser';
  size: [number, number];
  offset?: [number, number];
  isTrigger?: boolean; // Whether this collider should only trigger events without physical collision
  laser?: {
    aim: Point;
    laserWidth: number;
    laserLength: number;
  };
  enabled?: boolean;
}

/**
 * A 3D collision volume (CollisionWorldSystem). Static shapes are in the entity's frame, placed
 * by its Transform3DComponent's translation and rotation (scale is not applied; an entity
 * without one sits at the origin). A capsule stands upright with its bottom on a point the
 * character movement owns (CharacterMovementComponent.ground).
 */
export type Collider3DShape =
  // A static triangle soup. With a tolerance the collision world may collide with a reduced
  // surface that strays from these triangles by at most that distance.
  | { kind: 'mesh'; positions: Float32Array; indices: Uint32Array; tolerance?: number }
  // A static box around `center`
  | { kind: 'box'; center: Vec3; halfExtents: Vec3 }
  // Static endless ground: solid below the plane through the entity's origin facing its +y
  | { kind: 'plane' }
  // A character's body: `height` from the bottom of the capsule to its top. One that `blocks` and
  // any other body stop at each other; two that do not walk through one another
  | { kind: 'capsule'; radius: number; height: number; blocks?: boolean }
  // A tube, a sensor that blocks nothing: a capsule along each segment of the line through
  // `points` (x y z each, in the entity's frame), as thick as the mean of `radii` (one a point)
  // at its ends. It meets the static world through queries (CollisionWorldSystem.castTube)
  | { kind: 'tube'; points: ArrayLike<number>; radii: ArrayLike<number> };

export interface Collider3DProps {
  shape3D: Collider3DShape;
  isTrigger?: boolean;
  enabled?: boolean;
}

export type ColliderProps = Collider2DProps | Collider3DProps;

export class ColliderComponent extends Component {
  static componentName = 'Collider';
  type: 'circle' | 'rect' | 'laser' = 'circle';
  size: [number, number] = [0, 0];
  offset: [number, number] = [0, 0];
  // The 3D volume; undefined on a 2D collider
  shape3D: Collider3DShape | undefined = undefined;
  // A disabled collider stays on the entity but takes part in no collision or query
  enabled = true;
  // The 3D volume's collider in the collision world, while it has one
  body: CollisionBody | undefined = undefined;
  private isTrigger = false; // If true, this collider will only trigger events without physical collision
  private isColliding: boolean = false; // Current collision state of this collider
  private collidingEntities: Set<string> = new Set(); // Set of entity IDs that are currently colliding with this collider
  private laser?: {
    aim: Point;
    laserWidth: number;
    laserLength: number;
    // Cached direction and length for performance optimization
    cachedDirection?: [number, number];
    cachedLength?: number;
    cachedLengthSquared?: number;
  };

  constructor(props: ColliderProps) {
    super(ColliderComponent.componentName);
    this.apply(props);
  }

  recreate(props: ColliderProps): void {
    this.reset();
    this.apply(props);
  }

  onDetach(): void {
    this.body?.release();
    this.body = undefined;
    super.onDetach();
  }

  private apply(props: ColliderProps): void {
    this.isTrigger = props.isTrigger || false;
    this.enabled = props.enabled ?? true;
    if ('shape3D' in props) {
      this.shape3D = props.shape3D;
      return;
    }
    this.type = props.type;
    this.size = props.size;
    this.offset = props.offset || [0, 0];
    this.laser = props.laser;

    // Pre-calculate laser direction if laser is provided
    if (this.laser) {
      this.updateLaserDirection([0, 0]); // Initial calculation with dummy position
    }
  }

  /**
   * Update laser direction cache for performance optimization
   * This method should be called whenever the laser aim or position changes
   */
  updateLaserDirection(position: Point): void {
    if (!this.laser) return;

    const dx = this.laser.aim[0] - position[0];
    const dy = this.laser.aim[1] - position[1];
    const lengthSquared = dx * dx + dy * dy;
    const length = Math.sqrt(lengthSquared);

    // Cache the direction vector and length
    this.laser.cachedDirection = [dx / length, dy / length];
    this.laser.cachedLength = length;
    this.laser.cachedLengthSquared = lengthSquared;
  }

  /**
   * Get cached laser direction for performance optimization
   */
  getCachedLaserDirection(): [number, number] | undefined {
    return this.laser?.cachedDirection;
  }

  /**
   * Get cached laser length for performance optimization
   */
  getCachedLaserLength(): number | undefined {
    return this.laser?.cachedLength;
  }

  /**
   * Get cached laser length squared for performance optimization
   */
  getCachedLaserLengthSquared(): number | undefined {
    return this.laser?.cachedLengthSquared;
  }

  getBounds(): { x: number; y: number; width: number; height: number } {
    const position = this.entity?.getComponent<TransformComponent>('TransformComponent')
      ?.position || [0, 0];
    return {
      x: position[0] + this.offset[0],
      y: position[1] + this.offset[1],
      width: this.size[0],
      height: this.size[1],
    };
  }

  getCollider(): Collider2DProps {
    return {
      type: this.type,
      size: this.size,
      offset: this.offset,
      laser: this.laser,
    };
  }

  getCollisionArea(position: Point, out?: RectArea): RectArea {
    const [x, y] = position;

    switch (this.type) {
      case 'rect':
        return this.getRectCollisionArea(x, y, out);
      case 'circle':
        return this.getCircleCollisionArea(x, y, out);
      case 'laser':
        return this.getLaserCollisionArea(x, y, out);
      default:
        return out ?? [0, 0, 0, 0];
    }
  }

  private getRectCollisionArea(x: number, y: number, out?: RectArea): RectArea {
    const [width, height] = this.size;
    const [offsetX = 0, offsetY = 0] = this.offset || [0, 0];
    const radius = Math.max(width, height) / 2;
    if (out) {
      out[0] = x + offsetX - radius;
      out[1] = y + offsetY - radius;
      out[2] = radius * 2;
      out[3] = radius * 2;
      return out;
    }
    return [x + offsetX - radius, y + offsetY - radius, radius * 2, radius * 2];
  }

  private getCircleCollisionArea(x: number, y: number, out?: RectArea): RectArea {
    const [width, height] = this.size;
    const [offsetX = 0, offsetY = 0] = this.offset || [0, 0];
    if (out) {
      out[0] = x + offsetX - width / 2;
      out[1] = y + offsetY - height / 2;
      out[2] = width;
      out[3] = height;
      return out;
    }
    return [x + offsetX - width / 2, y + offsetY - height / 2, width, height];
  }

  private getLaserCollisionArea(x: number, y: number, out?: RectArea): RectArea {
    if (!this.laser) {
      return out ?? [0, 0, 0, 0];
    }
    const [width, height] = this.size;

    // Use cached direction if available, otherwise calculate
    let dirX: number, dirY: number;
    if (this.laser.cachedDirection) {
      [dirX, dirY] = this.laser.cachedDirection;
    } else {
      // Fallback to calculation if cache is not available
      const dx = this.laser.aim[0] - x;
      const dy = this.laser.aim[1] - y;
      const length = Math.sqrt(dx * dx + dy * dy);
      dirX = dx / length;
      dirY = dy / length;
    }

    // Calculate the bounding box that encompasses the laser path
    const halfWidth = width / 2;
    const halfHeight = height / 2;

    // Calculate the four corners of the bounding box
    const corners = [
      [x - halfWidth, y - halfHeight],
      [x + halfWidth, y - halfHeight],
      [x + halfWidth, y + halfHeight],
      [x - halfWidth, y + halfHeight],
    ];

    // Project corners onto the laser direction
    const minX = Math.min(...corners.map((c) => c[0]));
    const maxX = Math.max(...corners.map((c) => c[0]));
    const minY = Math.min(...corners.map((c) => c[1]));
    const maxY = Math.max(...corners.map((c) => c[1]));

    if (out) {
      out[0] = minX;
      out[1] = minY;
      out[2] = maxX - minX;
      out[3] = maxY - minY;
      return out;
    }
    return [minX, minY, maxX - minX, maxY - minY];
  }

  isTriggerOnly(): boolean {
    return this.isTrigger;
  }

  setColliding(isColliding: boolean, entityId?: string): void {
    this.isColliding = isColliding;
    if (entityId) {
      if (isColliding) {
        this.collidingEntities.add(entityId);
      } else {
        this.collidingEntities.delete(entityId);
      }
    }
  }

  getCollidingEntities(): string[] {
    return Array.from(this.collidingEntities);
  }

  isCurrentlyColliding(): boolean {
    return this.isColliding;
  }

  reset(): void {
    super.reset();
    this.type = 'circle';
    this.size[0] = 0;
    this.size[1] = 0;
    this.offset[0] = 0;
    this.offset[1] = 0;
    this.isTrigger = false;
    this.isColliding = false;
    this.collidingEntities.clear();
    this.laser = undefined;
    this.shape3D = undefined;
    this.enabled = true;
    this.body = undefined;
  }
}
