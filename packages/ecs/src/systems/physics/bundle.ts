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
  // Whether the prop simulation checks itself each call and warns of what it finds
  propChecks?: boolean;
}

export function physicsSystems({ propBackend, propChecks }: PhysicsSystemsOptions): SystemBundle {
  return systemBundle('physics', [
    new Transform3DSystem(),
    new CollisionWorldSystem(),
    new PropEmitterSystem(),
    new PropActionSystem(),
    new PropWorldSystem(propBackend, propChecks),
  ]);
}

/** The name airWaveSystems' bundle goes by, to remove it. */
export const AIR_WAVE_FLIGHT = 'airWaveFlight';

/**
 * The air waves the sweeps throw off as they end, flown as long as the bundle is added, apart
 * from physicsSystems: without it, no sweep throws one, and removed, those flying are gone.
 */
export function airWaveSystems(): SystemBundle {
  return systemBundle(AIR_WAVE_FLIGHT, [new AirWaveSystem()]);
}
