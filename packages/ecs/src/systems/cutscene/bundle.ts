import { systemBundle, type SystemBundle } from '../../core/ecs/SystemBundle';
import { CutsceneSystem } from './CutsceneSystem';

// A cutscene's clock; its actors are posed and its shots shown by the systems that pose and show
// any timeline
export function cutsceneSystems(): SystemBundle {
  return systemBundle('cutscene', [new CutsceneSystem()]);
}
