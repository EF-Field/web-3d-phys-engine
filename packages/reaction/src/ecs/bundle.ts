import { systemBundle, type SystemBundle } from '@ecs/core/ecs/SystemBundle';
import { AirMomentumSystem } from './AirMomentumSystem';
import { ReactionSystem } from './ReactionSystem';

// The reaction step and the air's momentum exchange with the scene
export function reactionSystems(): SystemBundle {
  return systemBundle('reaction', [new AirMomentumSystem(), new ReactionSystem()]);
}
