import { Physics } from '@physics';
import { vec3 } from 'gl-matrix';
import type { MoveTier } from '../../components/combat/CastEffectsComponent';
import type { ForceFieldPulse } from '../../components/physics/ForceFieldComponent';
import type { WaveMedium } from '../../components/physics/WaveComponent';
import type { KickAway, KickLob } from '../../components/physics/WorldActionsComponent';
import type { Entity } from '../../core/ecs/Entity';
import type { World } from '../../core/ecs/World';
import { airBladeOf, createAirWaveEntity } from './airWave';
import { createBlastEntity, createImpulseEntity, createShatterEntity } from './burst';
import { createForceFieldEntity } from './forceField';
import { createHeatFieldEntity } from './heatField';
import { createWaveEntity } from './wave';
import { createWindMotorEntity } from './windMotor';

/**
 * A physical effect on the world, by what it is and how strong, never by what sets it off: SI
 * units, its places about where it is laid, turned with what lays it (+z its forward). Each
 * becomes an entity of its own (createWorldEffect), which its own system runs:
 * - `blast`: an explosion on the ground, or a hit on it, of `energy` J, the part `ground` of it
 *   into the ground (BlastComponent);
 * - `impulse`: every prop in `region` gains `velocity`, or that of its own throw to one place
 *   or away from where it is laid: a launch, a push, a pull (ImpulseComponent);
 * - `field`: a force field over `region` for `seconds` once its `delay` is over (without, until
 *   it is removed), in the pulses of `pulse` if given, a radial law's source where it is laid
 *   (ForceFieldComponent);
 * - `heat`: matter at `temperature` K fills `region` for `seconds` (HeatFieldComponent);
 * - `wind`: the air about where it is laid blows as its motor has it, for `seconds`
 *   (WindMotorComponent);
 * - `shatter`: every body that can break with any of it in `region` does, its shards bursting at
 *   `energy` J/kg or the body's own (ShatterComponent);
 * - `wave`: a wave through the ground or the air alone (WaveComponent);
 * - `airBlade`: an air blade about `arc` (points x, y, z, metres) flying along `way` (forward
 *   where not given), as strong as its `tier` (AirWaveComponent).
 */
export type WorldEffect =
  | { kind: 'blast'; energy: number; ground: number }
  | {
      kind: 'impulse';
      region: Physics.Volume.Shape;
      velocity: Physics.Vec3 | KickLob | Omit<KickAway, 'from'>;
      spread?: number;
      ballistic?: boolean;
    }
  | {
      kind: 'field';
      region: Physics.Volume.Shape;
      law: Physics.Field.Law;
      damping: number;
      delay?: number;
      seconds?: number;
      pulse?: ForceFieldPulse;
    }
  | {
      kind: 'heat';
      region: Physics.Volume.Shape;
      temperature: number;
      conductance: number;
      seconds: number;
    }
  | { kind: 'wind'; motor: Physics.Wind.Motor; seconds: number }
  | { kind: 'shatter'; region: Physics.Volume.Shape; energy?: number }
  | { kind: 'wave'; medium: WaveMedium; energy: number; width?: number }
  | { kind: 'airBlade'; arc: number[]; way?: Physics.Vec3; tier: MoveTier };

/** Where an effect is laid: world units, the way its forward (+z) faces, world units a metre. */
export interface EffectPlace {
  at: Physics.Vec3;
  facing?: Physics.Volume.Quat;
  unit: number;
}

const FORWARD: Physics.Volume.Quat = [0, 0, 0, 1];

/**
 * Lays `effect` in the world, an entity of its own from then on: the one way in for whatever sets
 * one off — a cast, a projectile's hit, the scene. None for one too weak to show (a wave's).
 */
export function createWorldEffect(
  world: World,
  effect: WorldEffect,
  { at, facing = FORWARD, unit }: EffectPlace,
): Entity | undefined {
  const regionOf = (region: Physics.Volume.Shape) =>
    Physics.Volume.rescale(Physics.Volume.turned(region, facing), [0, 0, 0], 1 / unit);
  switch (effect.kind) {
    case 'blast':
      return createBlastEntity(world, { ...effect, at });
    case 'impulse': {
      const { velocity, spread = 0, ballistic = false } = effect;
      return createImpulseEntity(world, {
        at,
        region: regionOf(effect.region),
        velocity:
          'to' in velocity
            ? velocity
            : 'away' in velocity
              ? { ...velocity, from: at }
              : turn(velocity, facing),
        spread,
        ballistic,
      });
    }
    case 'field': {
      const { law, damping, delay = 0, seconds, pulse } = effect;
      return createForceFieldEntity(world, {
        at,
        region: regionOf(effect.region),
        law:
          law.kind === 'uniform' ? { ...law, acceleration: turn(law.acceleration, facing) } : law,
        damping,
        delay,
        seconds: seconds === undefined ? undefined : delay + seconds,
        pulse,
      });
    }
    case 'heat':
      return createHeatFieldEntity(world, { ...effect, at, region: regionOf(effect.region) });
    case 'wind': {
      const [x, , z] = turn([0, 0, 1], facing);
      const flat = Math.hypot(x, z) || 1;
      const forward: [number, number] = [x / flat, z / flat];
      return createWindMotorEntity(world, { ...effect, at, forward });
    }
    case 'shatter':
      return createShatterEntity(world, { ...effect, at, region: regionOf(effect.region) });
    case 'wave':
      return createWaveEntity(world, { ...effect, center: at });
    case 'airBlade': {
      const arc = effect.arc.flatMap((_, i) =>
        i % 3 === 0 ? turn([effect.arc[i], effect.arc[i + 1], effect.arc[i + 2]], facing) : [],
      );
      const blade = airBladeOf(arc, turn(effect.way ?? [0, 0, 1], facing), effect.tier);
      return blade && createAirWaveEntity(world, { ...blade, anchor: at, unit });
    }
  }
}

function turn(v: Physics.Vec3, facing: Physics.Volume.Quat): Physics.Vec3 {
  const out: Physics.Vec3 = [0, 0, 0];
  vec3.transformQuat(out, v, facing);
  return out;
}
