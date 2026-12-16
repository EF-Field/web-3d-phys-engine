import { systemBundle, type SystemBundle } from '../../core/ecs/SystemBundle';
import { CharacterMovementSystem } from './CharacterMovementSystem';
import { FlinchSystem } from './FlinchSystem';
import { LocomotionAnimSystem } from './LocomotionAnimSystem';
import { PlayerControlSystem } from './PlayerControlSystem';
import { RootFrameSystem } from './RootFrameSystem';
import { SquadFollowSystem } from './SquadFollowSystem';
import { WanderSystem } from './WanderSystem';

// A character moved by the player's keys, its squad or on its own, and its locomotion state from the move
export function movementSystems(): SystemBundle {
  return systemBundle('movement', [
    new PlayerControlSystem(),
    new FlinchSystem(),
    new WanderSystem(),
    new SquadFollowSystem(),
    new LocomotionAnimSystem(),
    new CharacterMovementSystem(),
    new RootFrameSystem(),
  ]);
}
