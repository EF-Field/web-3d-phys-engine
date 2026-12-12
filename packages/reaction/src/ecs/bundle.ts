import { systemBundle, type SystemBundle } from '@ecs/core/ecs/SystemBundle';
import { AirMomentumSystem } from './AirMomentumSystem';
import { AirWindowSystem } from './AirWindowSystem';
import { ReactionSystem } from './ReactionSystem';

// The reaction step, where the air's window lies and the air's momentum exchange with the scene
export function reactionSystems(): SystemBundle {
  return systemBundle('reaction', [
    new AirWindowSystem(),
    new AirMomentumSystem(),
    new ReactionSystem(),
  ]);
}
