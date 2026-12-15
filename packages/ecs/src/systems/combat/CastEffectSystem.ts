import { Physics } from '@physics';
import { mat4, quat } from 'gl-matrix';
import {
  type CastEffect,
  CastEffectsComponent,
  type CastEnergy,
  type CastMove,
  type CastWorldEffect,
} from '../../components/combat/CastEffectsComponent';
import {
  MotionSourceComponent,
  realMotionGain,
} from '../../components/combat/MotionSourceComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { createWorldEffect, type WorldEffect } from '../../entities/areaEffects/worldEffect';
import { CollisionWorldSystem } from '../physics/CollisionWorldSystem';
import { castCenterOf } from './castCenter';

const DOWN: Physics.Vec3 = [0, -1, 0];
// Metres over its center the ground is looked for from: a center on the ground may lie just in it
const GROUND_PROBE = 0.5;

/**
 * Lays in the world what the characters' casts open (CastEffectsComponent `lay`), each once, when
 * where it centers is first found: it works out what the effect takes from its caster — where it
 * is, the way it faces, the energy of its body — and hands the rest to createWorldEffect. An
 * effect whose center has not been found acts nowhere yet. Runs ahead of MotionEffectSystem,
 * which moves on what a body's fall is measured from.
 */
export class CastEffectSystem extends System {
  static readonly systemName = 'CastEffectSystem';

  private readonly scratch = mat4.create();

  constructor() {
    super(CastEffectSystem.systemName, SystemPriorities.CAST_EFFECTS, 'render');
  }

  update(): void {
    const unit = this.world
      .getEntitiesWithComponents([WorldActionsComponent])[0]
      ?.tryGetComponent(WorldActionsComponent)?.unit;
    if (unit === undefined) return;
    for (const caster of this.world.getEntitiesWithComponents([CastEffectsComponent])) {
      const casts = caster.getComponent<CastEffectsComponent>(CastEffectsComponent.componentName);
      for (const move of casts.active) {
        if (move.effect.kind === 'lay' && !move.dealt) this.lay(caster, move, move.effect, unit);
      }
    }
  }

  private lay(
    caster: Entity,
    move: CastMove,
    { center, above = 0, ground, effect }: Extract<CastEffect, { kind: 'lay' }>,
    unit: number,
  ): void {
    const found = castCenterOf(this.world, caster, center, unit, this.scratch);
    if (!found) return;
    let at: Physics.Vec3 | undefined = [found[0], found[1], found[2]];
    if (ground !== undefined) at = this.groundUnder(at, ground, unit);
    if (!at) {
      move.dealt = true;
      return;
    }
    at[1] += above * unit;
    const laid = this.resolve(caster, effect, at, unit);
    if (laid === 'pending') return;
    move.dealt = true;
    if (!laid) return;
    const placement = caster.tryGetComponent(Transform3DComponent)?.getWorldMatrix(this.scratch);
    const [x, y, z, w] = placement ? mat4.getRotation(quat.create(), placement) : [0, 0, 0, 1];
    createWorldEffect(this.world, laid, { at, facing: [x, y, z, w], unit });
  }

  // The ground no further than `reach` metres under `at`; `at` itself in a world with no collision
  private groundUnder(at: Physics.Vec3, reach: number, unit: number): Physics.Vec3 | undefined {
    const collision = this.world.getSystem<CollisionWorldSystem>(
      CollisionWorldSystem.systemName,
      this.priority,
    );
    if (!collision) return at;
    const from: Physics.Vec3 = [at[0], at[1] + GROUND_PROBE * unit, at[2]];
    const hit = collision.castGround(from, DOWN, (GROUND_PROBE + reach) * unit);
    return hit ? [hit.point[0], hit.point[1], hit.point[2]] : undefined;
  }

  // A cast's effect with what it takes from its caster worked out: 'pending' while the cast has
  // not found the place it throws to, none for a blast of a caster with no body to give it energy
  private resolve(
    caster: Entity,
    effect: CastWorldEffect,
    at: Physics.Vec3,
    unit: number,
  ): WorldEffect | 'pending' | undefined {
    switch (effect.kind) {
      case 'blast': {
        const source = caster.tryGetComponent(MotionSourceComponent);
        const ground = effect.ground ?? (source?.gain ?? realMotionGain()).ground;
        if (typeof effect.energy === 'number') return { ...effect, energy: effect.energy, ground };
        if (!source) return undefined;
        return { ...effect, energy: energyOf(effect.energy, source, at[1] / unit), ground };
      }
      case 'impulse': {
        const { velocity } = effect;
        if (!('to' in velocity)) return { ...effect, velocity };
        const to = castCenterOf(this.world, caster, velocity.to, unit, this.scratch);
        if (!to) return 'pending';
        return { ...effect, velocity: { to: [to[0], to[1], to[2]], rise: velocity.rise } };
      }
      default:
        return effect;
    }
  }
}

// J: the weight of body and weapon over a height. Of a fall that is the height it came down from
// onto `floor` (metres): its speed as its clip moves it is not that, a clip may dive faster than
// anything falls
function energyOf(energy: CastEnergy, source: MotionSourceComponent, floor: number): number {
  const weight = (source.mass + source.weaponMass) * Physics.const.GRAVITY;
  const { gain } = source;
  if (energy.of === 'fall') return weight * Math.max(0, source.fallFrom - floor) * gain.impact;
  const tier = energy.tier ? gain.tier[energy.tier] : 1;
  return energy.times * weight * source.jumpHeight * gain.impact * tier;
}
