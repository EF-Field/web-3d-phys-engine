import type { Physics } from '@physics';
import { mat4 } from 'gl-matrix';
import {
  type CastArea,
  CastEffectsComponent,
  type CastMove,
} from '../../components/combat/CastEffectsComponent';
import { dealAction, WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { createForceFieldEntity } from '../../entities/areaEffects/forceField';
import { castCenterOf } from './castCenter';

/**
 * Lays the body forces the characters' casts open (CastEffectsComponent: kick, pull, field) in
 * the world, an upright cylinder about where their cast centers when that is first found: a kick
 * and a pull are dealt once into the scene's WorldActionsComponent; a field becomes a force field
 * entity (createForceFieldEntity) that lasts the effect's seconds
 * on its own, removed by LifecycleSystem. An effect whose center has not been found acts nowhere
 * yet.
 */
export class ForceFieldSystem extends System {
  static readonly systemName = 'ForceFieldSystem';

  private readonly centerScratch = mat4.create();

  constructor() {
    super(ForceFieldSystem.systemName, SystemPriorities.FORCE_FIELDS, 'render');
  }

  update(): void {
    const out = this.world
      .getEntitiesWithComponents([WorldActionsComponent])[0]
      ?.tryGetComponent(WorldActionsComponent);
    if (!out) return;
    for (const caster of this.world.getEntitiesWithComponents([CastEffectsComponent])) {
      const casts = caster.getComponent<CastEffectsComponent>(CastEffectsComponent.componentName);
      for (const move of casts.active) if (!move.dealt) this.lay(out, caster, move);
    }
  }

  private lay(out: WorldActionsComponent, caster: Entity, move: CastMove): void {
    const { effect } = move;
    if (effect.kind !== 'kick' && effect.kind !== 'pull' && effect.kind !== 'field') return;
    const shape = this.areaOf(caster, effect.area, out.unit);
    if (!shape) return;
    move.dealt = true;
    switch (effect.kind) {
      case 'kick':
        dealAction(out, {
          kind: 'kick',
          shape,
          velocity: [...effect.velocity],
          spread: effect.spread ?? 0,
          ballistic: effect.ballistic ?? false,
        });
        break;
      case 'pull':
        dealAction(out, { kind: 'pull', shape, speed: effect.speed, seconds: move.seconds });
        break;
      case 'field':
        createForceFieldEntity(this.world, {
          base: shape.base,
          radius: shape.radius,
          height: shape.height,
          acceleration: [...effect.acceleration],
          attraction: effect.attraction?.acceleration,
          core: effect.attraction && (effect.attraction.above - effect.area.above) * out.unit,
          damping: effect.rate,
          delay: effect.delay ?? 0,
          seconds: (effect.delay ?? 0) + move.seconds,
        });
        break;
    }
  }

  // The cylinder an area fills about where its cast centers, world units
  private areaOf(
    caster: Entity,
    area: CastArea,
    unit: number,
  ): Physics.Volume.Cylinder | undefined {
    const center = castCenterOf(this.world, caster, area.center, this.centerScratch);
    if (!center) return undefined;
    return {
      kind: 'cylinder',
      base: [center[0], center[1] + area.above * unit, center[2]],
      radius: area.radius * unit,
      height: area.height * unit,
    };
  }
}
