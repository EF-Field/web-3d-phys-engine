import { systemBundle, type SystemBundle } from '../../core/ecs/SystemBundle';
import { CharacterMovementSystem } from './CharacterMovementSystem';
import { LocomotionAnimSystem } from './LocomotionAnimSystem';
import { PlayerControlSystem } from './PlayerControlSystem';
import { RootFrameSystem } from './RootFrameSystem';
import { SquadFollowSystem } from './SquadFollowSystem';

// A character moved by the player's keys or its squad, and its locomotion state from the move
export function movementSystems(): SystemBundle {
  return systemBundle('movement', [
    new PlayerControlSystem(),
    new SquadFollowSystem(),
    new LocomotionAnimSystem(),
    new CharacterMovementSystem(),
    new RootFrameSystem(),
  ]);
}
