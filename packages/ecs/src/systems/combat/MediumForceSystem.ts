import { mat4 } from 'gl-matrix';
import { MediumForceSourceComponent } from '../../components/combat/MediumForceSourceComponent';
import {
  MediumForcesComponent,
  type WorldForceShape,
} from '../../components/physics/MediumForcesComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';
import type { Vec3 } from '../../types/types';
import { strikeCenterOf } from './strikeCenter';

// Kicks kept while nothing reads them
const UNREAD = 64;

/**
 * Places the forces the characters' casts put on the medium (MediumForceSourceComponent) around
 * where each centers this frame, into the scene's MediumForcesComponent: the held ones anew
 * every frame, each kick once. A force whose center the cast has not found acts nowhere.
 */
export class MediumForceSystem extends System {
  static readonly systemName = 'MediumForceSystem';

  private readonly placement = mat4.create();

  constructor() {
    super(MediumForceSystem.systemName, SystemPriorities.MEDIUM_FORCES, 'render');
  }

  update(): void {
    const out = this.world
      .getEntitiesWithComponents([MediumForcesComponent])[0]
      ?.tryGetComponent(MediumForcesComponent);
    if (!out) return;
    out.active.length = 0;
    if (out.kicks.length > UNREAD) out.kicks.length = 0;
    const { unit } = out;
    for (const caster of this.world.getEntitiesWithComponents([MediumForceSourceComponent])) {
      const source = caster.getComponent<MediumForceSourceComponent>(
        MediumForceSourceComponent.componentName,
      );
      for (const move of source.active) {
        const { effect } = move;
        if (effect.kind === 'kick' && move.dealt) continue;
        const center = strikeCenterOf(this.world, caster, effect.center, this.placement);
        if (!center) continue;
        const at: Vec3 = [center[0], center[1] + effect.above * unit, center[2]];
        if (effect.kind === 'attract') {
          out.active.push({
            kind: 'attract',
            center: at,
            radius: effect.radius * unit,
            height: effect.height * unit,
            speed: effect.speed,
          });
          continue;
        }
        const shape: Extract<WorldForceShape, { kind: 'column' }> = {
          kind: 'column',
          base: at,
          radius: effect.radius * unit,
          height: effect.height * unit,
        };
        switch (effect.kind) {
          case 'accelerate':
            out.active.push({ kind: 'accelerate', shape, acceleration: [...effect.acceleration] });
            break;
          case 'damp':
            out.active.push({ kind: 'damp', shape, rate: effect.rate });
            break;
          case 'kick':
            move.dealt = true;
            out.kicks.push({ shape, velocity: [...effect.velocity] });
            break;
        }
      }
    }
  }
}
