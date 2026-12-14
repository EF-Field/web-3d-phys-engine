import { BlastWaveComponent, blastSpent } from '../../components/physics/BlastWaveComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';

/**
 * Runs the blast waves on (BlastWaveComponent), each frame: each ages, its front running out,
 * and one that has run past its reach is removed. Runs ahead of the impacts, so a wave set off
 * this frame is as old as nothing when what it moves reads it.
 */
export class BlastWaveSystem extends System {
  static readonly systemName = 'BlastWaveSystem';

  constructor() {
    super(BlastWaveSystem.systemName, SystemPriorities.BLAST_WAVES, 'render');
  }

  update(deltaTime: number): void {
    if (!(deltaTime > 0)) return;
    for (const entity of this.world.getEntitiesWithComponents([BlastWaveComponent])) {
      const wave = entity.getComponent<BlastWaveComponent>(BlastWaveComponent.componentName);
      wave.age += deltaTime;
      if (blastSpent(wave)) this.world.removeEntity(entity);
    }
  }
}
