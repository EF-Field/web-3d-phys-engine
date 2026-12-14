import { AirFlowComponent } from '@ecs/components/physics/AirFlowComponent';
import { PhysicsZoneComponent } from '@ecs/components/physics/PhysicsZoneComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import { systemBundle, type SystemBundle } from '@ecs/core/ecs/SystemBundle';
import type { IWorld } from '@ecs/core/ecs/types';
import { AirMomentumSystem } from './AirMomentumSystem';
import { AirWindowSystem } from './AirWindowSystem';
import { REACTION_COMPONENTS } from './components';
import { FlameViewSystem } from './FlameViewSystem';
import { HeatFieldSystem } from './HeatFieldSystem';
import { airSimulation, type ReactionMediumComponent } from './ReactionMediumComponent';
import { ReactionSystem } from './ReactionSystem';
import { ReactivePropsSystem } from './ReactivePropsSystem';

// The reaction step, where the air's window lies, the air's momentum exchange with the scene,
// the heat laid in it, and the loose props as carriers with the flames over them
export function reactionSystems(): SystemBundle {
  return systemBundle(
    'reaction',
    [
      new AirWindowSystem(),
      new AirMomentumSystem(),
      new ReactivePropsSystem(),
      new HeatFieldSystem(),
      new ReactionSystem(),
      new FlameViewSystem(),
    ],
    { components: REACTION_COMPONENTS },
  );
}

/** The name simulatedPhysicsSystems' bundle goes by, to remove it. */
export const SIMULATED_PHYSICS = 'simulatedPhysics';

export interface SimulatedPhysicsOptions {
  // The scene's air as it is to be simulated: its medium, with its grid (ReactionMediumComponent.air)
  air: () => ReactionMediumComponent;
  // The air's entity's label
  label?: string;
}

/**
 * Simulated physics for a scene (PhysicsZoneComponent's `simulated` level): the reaction step
 * with the scene's air on the GPU, which the moves push and whose flow the loose props move in,
 * laid as an entity of its own as the bundle is added and taken away as it is removed. The props
 * within the air's grid are worked out at the simulated level; the rest stay simple.
 */
export function simulatedPhysicsSystems({ air, label }: SimulatedPhysicsOptions): SystemBundle {
  let entity: Entity | undefined;
  let scene: ReactionMediumComponent | undefined;
  return systemBundle(SIMULATED_PHYSICS, [reactionSystems()], {
    attach: (world: IWorld) => {
      const medium = air();
      scene = medium;
      const laid = world.createEntity('object') as Entity;
      if (label) laid.setLabel(label);
      laid.addComponent(medium);
      laid.addComponent(new AirFlowComponent());
      laid.addComponent(airSimulation(medium));
      laid.addComponent(new PhysicsZoneComponent({ level: 'simulated', region: 'airGrid' }));
      world.addEntity(laid);
      entity = laid;
    },
    detach: (world: IWorld) => {
      if (entity) world.removeEntity(entity);
      entity = undefined;
      // The thread the scene's reactions may be stepped on is free again
      scene?.reactions.dispose();
      scene = undefined;
    },
  });
}
