import { Component } from '../../core/ecs/Component';
import type { AirSource } from '../../systems/physics/propAir';
import type {
  AirWaveInput,
  BlastInput,
  HoldInput,
  KickInput,
  SweepInput,
  VortexInput,
  WindInput,
} from '../../systems/physics/props/protocol';

/**
 * What acts on the loose props this frame, for the prop simulation (PropWorldSystem): the moving
 * air — every wake point at its velocity since the last frame — the blast waves running, the
 * kicks dealt, the blades sweeping and the vortices turning, the force fields they lie in, and the
 * sweep strikes going on.
 */
export interface PropFrameActions {
  sources: AirSource[];
  blasts: BlastInput[];
  kicks: KickInput[];
  sweeps: SweepInput[];
  holds: HoldInput[];
  airWaves: AirWaveInput[];
  vortices: VortexInput[];
  winds: WindInput[];
  strikes: number[];
}

/**
 * The scene's prop actions of this frame, rewritten each frame by PropActionSystem and read by
 * whoever hands them on or shows them.
 */
export class PropActionsComponent extends Component {
  static componentName = 'PropActions';

  readonly actions: PropFrameActions = {
    sources: [],
    blasts: [],
    kicks: [],
    sweeps: [],
    holds: [],
    airWaves: [],
    vortices: [],
    winds: [],
    strikes: [],
  };

  constructor() {
    super(PropActionsComponent.componentName);
  }

  recreate(): void {
    this.reset();
  }

  reset(): void {
    super.reset();
    for (const list of Object.values(this.actions)) list.length = 0;
  }
}
