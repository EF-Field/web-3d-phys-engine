import { Component } from '../../core/ecs/Component';
import type { Vec3 } from '../../types/types';

/**
 * A scene's moving air as a grid of cells (a staggered grid: each velocity component lives on
 * the faces across its axis), in metres and laid at `origin` in the world, `unit` world units a
 * metre: what the loose props feel
 * as wind. `u` holds (nx+1)·ny·nz values, `v` nx·(ny+1)·nz, `w` nx·ny·(nz+1), x fastest, y up;
 * `density` one per cell. Beyond the grid the air moves at `wind` and weighs `ambientDensity`.
 */
export interface AirFlowField {
  // World units a metre
  unit: number;
  // Where the corner of cell (0, 0, 0) lies, world units
  origin: Vec3;
  // Metres
  cellSize: number;
  nx: number;
  ny: number;
  nz: number;
  // m/s through the faces
  u: ArrayLike<number>;
  v: ArrayLike<number>;
  w: ArrayLike<number>;
  // kg/m³
  density: ArrayLike<number>;
  // m/s
  wind: Vec3;
  ambientDensity: number;
}

/** The air flow the loose props move in (AirFlowField), written by whoever simulates the air. */
export class AirFlowComponent extends Component {
  static componentName = 'AirFlow';

  field: AirFlowField | undefined = undefined;

  constructor() {
    super(AirFlowComponent.componentName);
  }

  recreate(): void {
    this.reset();
  }

  reset(): void {
    super.reset();
    this.field = undefined;
  }
}
