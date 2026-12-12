import { systemBundle, type SystemBundle } from '../../core/ecs/SystemBundle';
import { AirWaveSystem } from './AirWaveSystem';
import { CollisionWorldSystem } from './CollisionWorldSystem';
import { PropActionSystem } from './PropActionSystem';
import { PropEmitterSystem } from './PropEmitterSystem';
import type { PropBackend } from './props/backend';
import { PropWorldSystem } from './props/PropWorldSystem';
import { Transform3DSystem } from './Transform3DSystem';

export interface PhysicsSystemsOptions {
  // Called when the prop world initializes, once the game has its worker pool
  propBackend: () => PropBackend;
}

export function physicsSystems({ propBackend }: PhysicsSystemsOptions): SystemBundle {
  return systemBundle('physics', [
    new Transform3DSystem(),
    new CollisionWorldSystem(),
    new PropEmitterSystem(),
    new AirWaveSystem(),
    new PropActionSystem(),
    new PropWorldSystem(propBackend),
  ]);
}
