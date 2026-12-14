import type { Physics } from '@physics';
import { Component } from '../../core/ecs/Component';

export interface AirWaveProps {
  // Metres, relative to its entity's position: the edge the blade lies along (x, y, z per point)
  arc: ArrayLike<number>;
  // m, per point of the arc: how far the blade reaches about it, thickest at its middle
  radii: ArrayLike<number>;
  // m/s
  velocity: Physics.Vec3;
  // J it is thrown with
  energy: number;
  // J: below this it can no longer hold together
  endEnergy: number;
}

/**
 * An air blade a strike throws off (sword qi), an entity of its own (createAirWaveEntity): a
 * crescent edge of air about `arc`, flying at `velocity` with `energy`, which is not the
 * blade's momentum but what the move gives it. It carries the energy as a body of `mass`
 * (2·E/v² as thrown) and meets the air as one of `dragArea`, so it slows the faster the faster
 * it goes, the momentum it loses going to the air it moves through (`shed`, the last step's).
 * What it hits costs it energy: the props it throws (`hit`, which ones already), and the ground,
 * which takes all it has left as a blast. What it does it does over all it swept in a step
 * (`moved`): it flies further in one than it is thick. AirWaveSystem flies it and removes it once its energy
 * is under `endEnergy`.
 */
export class AirWaveComponent extends Component {
  static componentName = 'AirWave';

  arc: Float32Array = new Float32Array(0);
  radii: Float32Array = new Float32Array(0);
  // m, the arc's length
  length = 0;
  velocity: Physics.Vec3 = [0, 0, 0];
  energy = 0;
  // J it was thrown with
  thrownEnergy = 0;
  endEnergy = 0;
  // kg and m² (C_d·A)
  mass = 0;
  dragArea = 0;
  // N·s the air around took from it over the last step, and m it went over it
  shed: Physics.Vec3 = [0, 0, 0];
  moved: Physics.Vec3 = [0, 0, 0];
  // The props it has thrown, by field and index (`${field}:${index}`)
  readonly hit = new Set<string>();

  constructor(props: AirWaveProps & { mass: number; dragArea: number }) {
    super(AirWaveComponent.componentName);
    this.assign(props);
  }

  recreate(props: AirWaveProps & { mass: number; dragArea: number }): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.arc = new Float32Array(0);
    this.radii = new Float32Array(0);
    this.length = 0;
    this.velocity = [0, 0, 0];
    this.energy = 0;
    this.thrownEnergy = 0;
    this.endEnergy = 0;
    this.mass = 0;
    this.dragArea = 0;
    this.shed = [0, 0, 0];
    this.moved = [0, 0, 0];
    this.hit.clear();
  }

  private assign(props: AirWaveProps & { mass: number; dragArea: number }): void {
    this.arc = Float32Array.from(props.arc);
    this.radii = Float32Array.from(props.radii);
    this.length = arcLength(this.arc);
    this.velocity = [...props.velocity];
    this.energy = props.energy;
    this.thrownEnergy = props.energy;
    this.endEnergy = props.endEnergy;
    this.mass = props.mass;
    this.dragArea = props.dragArea;
  }
}

/** The length of a curve given as points (x, y, z each). */
export function arcLength(arc: ArrayLike<number>): number {
  let length = 0;
  for (let i = 3; i + 2 < arc.length; i += 3) {
    length += Math.hypot(arc[i] - arc[i - 3], arc[i + 1] - arc[i - 2], arc[i + 2] - arc[i - 1]);
  }
  return length;
}
