import { systemBundle, type SystemBundle } from '../../core/ecs/SystemBundle';
import { FactoryRenderSystem } from './FactoryRenderSystem';
import { FactorySimulationSystem } from './FactorySimulationSystem';

export function factorySystems(): SystemBundle {
  return systemBundle('factory', [new FactorySimulationSystem(), new FactoryRenderSystem()]);
}
