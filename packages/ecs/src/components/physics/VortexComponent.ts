import { Component } from '../../core/ecs/Component';

/** The loop a blade shed over a frame: its near end then and now, its far end now and then. */
export type VortexLoop = [
  ArrayLike<number>,
  ArrayLike<number>,
  ArrayLike<number>,
  ArrayLike<number>,
];

/**
 * The vortex one swing of a blade sheds, an entity of its own (createVortexEntity): the rungs the
 * blade lay along frame after frame, from its near end (`root`) to its far end (`tip`), three
 * numbers a rung in world units relative to its entity's position, and between each two rungs
 * the loop shed over that frame: its circulation (m²/s) and core (m) as shed and its age
 * (seconds). VortexSystem ages it, carries its rungs on the air and removes it once its air has
 * gone still. It is air turning, and acts only as that: what lies in it feels its air.
 */
export class VortexComponent extends Component {
  static componentName = 'Vortex';

  root: number[] = [];
  tip: number[] = [];
  circulation: number[] = [];
  core: number[] = [];
  age: number[] = [];
  // The last rung as it was shed, relative to its entity: the next loop of its swing starts
  // from it, while the air carries the rungs off from where the blade left them
  lastRoot: [number, number, number] = [0, 0, 0];
  lastTip: [number, number, number] = [0, 0, 0];

  constructor() {
    super(VortexComponent.componentName);
  }

  recreate(): void {
    this.reset();
  }

  reset(): void {
    super.reset();
    this.root = [];
    this.tip = [];
    this.circulation = [];
    this.core = [];
    this.age = [];
    this.lastRoot = [0, 0, 0];
    this.lastTip = [0, 0, 0];
  }
}
