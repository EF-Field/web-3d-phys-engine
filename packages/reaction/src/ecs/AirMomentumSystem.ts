import { MotionImpulsesComponent } from '@ecs/components/combat/MotionImpulsesComponent';
import { AirFlowComponent } from '@ecs/components/physics/AirFlowComponent';
import { MediumForcesComponent } from '@ecs/components/physics/MediumForcesComponent';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { System } from '@ecs/core/ecs/System';
import { ReactionMediumComponent } from './ReactionMediumComponent';
import { gatherForces } from '../air/forces';
import { airFlowOf, forcesOf, kicksOf, pushesOf } from './worldFlow';

/**
 * The air's momentum with the rest of the scene: what the scene's moves gave
 * (MotionImpulsesComponent) and the kicks magic gave (MediumForcesComponent) become pushes the
 * air takes at its next step, the forces magic holds on it act on its cells, and the air's flow
 * is handed out as the scene's wind (AirFlowComponent). Momentum is an input of the air's step
 * and kept in no book, so this needs no part in the reaction step's settlement; it runs whether
 * or not the reactions are paused.
 */
export class AirMomentumSystem extends System {
  static readonly systemName = 'AirMomentumSystem';

  // What each scene's forces were last gathered into its cells from
  private readonly gathered = new WeakMap<ReactionMediumComponent, string>();

  constructor() {
    super(AirMomentumSystem.systemName, SystemPriorities.REACTION_MOMENTUM, 'logic');
  }

  update(): void {
    const scene = this.world
      .getEntitiesWithComponents([ReactionMediumComponent])[0]
      ?.tryGetComponent(ReactionMediumComponent);
    if (!scene) return;
    const flow = this.world
      .getEntitiesWithComponents([AirFlowComponent])[0]
      ?.tryGetComponent(AirFlowComponent);
    if (flow) flow.field = scene.air && airFlowOf(scene.air, scene.placement);
    this.force(scene);
    const motion = this.world
      .getEntitiesWithComponents([MotionImpulsesComponent])[0]
      ?.tryGetComponent(MotionImpulsesComponent);
    if (!motion || motion.records.length === 0) return;
    if (scene.air) scene.pushes.push(...pushesOf(motion.records, scene.placement));
    motion.records.length = 0;
  }

  // The forces magic puts on the air: the held ones into its cells (gathered anew only when they
  // change), the kicks as pushes
  private force(scene: ReactionMediumComponent): void {
    const forces = this.world
      .getEntitiesWithComponents([MediumForcesComponent])[0]
      ?.tryGetComponent(MediumForcesComponent);
    const { air, placement } = scene;
    if (!forces || !air) {
      scene.forces = undefined;
      this.gathered.delete(scene);
      return;
    }
    const held = forcesOf(forces.active, placement);
    const key = JSON.stringify(held);
    if (key !== this.gathered.get(scene)) {
      scene.forces = gatherForces(air, held);
      this.gathered.set(scene, key);
    }
    if (forces.kicks.length === 0) return;
    const density = air.reservoir.mass / air.reservoir.volume;
    scene.pushes.push(...kicksOf(forces.kicks, placement, density));
    forces.kicks.length = 0;
  }
}
