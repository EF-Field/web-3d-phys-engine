import { systemBundle, type SystemBundle } from '../../core/ecs/SystemBundle';
import { AirWaveSystem } from './AirWaveSystem';
import { BlastWaveSystem } from './BlastWaveSystem';
import { CollisionWorldSystem } from './CollisionWorldSystem';
import { PropActionSystem } from './PropActionSystem';
import { PropEmitterSystem } from './PropEmitterSystem';
import { PropLauncherSystem } from './PropLauncherSystem';
import type { PropBackend } from './props/backend';
import { PropWorldSystem } from './props/PropWorldSystem';
import { Transform3DSystem } from './Transform3DSystem';
import { VortexSystem } from './VortexSystem';

export interface PhysicsSystemsOptions {
  // Called when the prop world initializes, once the game has its worker pool
  propBackend: () => PropBackend;
  // Whether the prop simulation checks itself each call and warns of what it finds
  propChecks?: boolean;
}

export function physicsSystems({ propBackend, propChecks }: PhysicsSystemsOptions): SystemBundle {
  return systemBundle('physics', [
    new Transform3DSystem(),
    new CollisionWorldSystem(),
    new PropEmitterSystem(),
    new PropLauncherSystem(),
    new BlastWaveSystem(),
    new VortexSystem(),
    new AirWaveSystem(),
    new PropActionSystem(),
    new PropWorldSystem(propBackend, propChecks),
  ]);
}
