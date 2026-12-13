import type { Physics } from '@physics';
import { mat4, quat } from 'gl-matrix';
import {
  type CastArea,
  CastEffectsComponent,
  type CastHitShape,
  type CastMove,
  type CastVolumes,
} from '../../components/combat/CastEffectsComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { dealAction, WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { createForceFieldEntity } from '../../entities/areaEffects/forceField';
import { createHeatFieldEntity } from '../../entities/areaEffects/heatField';
import { castCenterOf } from './castCenter';

/**
 * Lays the body forces and the heat the characters' casts open (CastEffectsComponent: kick,
 * field, heat) in the world, an upright cylinder about where their cast centers when that is
 * first found (a kick's or a heat's hit volumes there, turned as the caster faces): a kick
 * is dealt once into the scene's WorldActionsComponent; a field becomes a force field
 * entity (createForceFieldEntity) and a heat a heat field entity (createHeatFieldEntity) that
 * last the effect's seconds on their own, removed by LifecycleSystem. An effect whose center
 * has not been found acts nowhere yet.
 */
export class ForceFieldSystem extends System {
  static readonly systemName = 'ForceFieldSystem';

  private readonly centerScratch = mat4.create();
  private readonly casterScratch = mat4.create();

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
    switch (effect.kind) {
      case 'kick': {
        const { area } = effect;
        const shape =
          'shapes' in area
            ? this.volumesOf(caster, area, out.unit)
            : this.areaOf(caster, area, out.unit);
        if (!shape) return;
        move.dealt = true;
        dealAction(out, {
          kind: 'kick',
          shape,
          velocity: [...effect.velocity],
          spread: effect.spread ?? 0,
          ballistic: effect.ballistic ?? false,
        });
        return;
      }
      case 'field': {
        const shape = this.areaOf(caster, effect.area, out.unit);
        if (!shape) return;
        move.dealt = true;
        const rise = ((effect.at ?? effect.area.above) - effect.area.above) * out.unit;
        createForceFieldEntity(this.world, {
          at: [shape.base[0], shape.base[1] + rise, shape.base[2]],
          region: { ...shape, base: [0, -rise, 0] },
          law: effect.law,
          damping: effect.rate,
          delay: effect.delay ?? 0,
          seconds: (effect.delay ?? 0) + move.seconds,
        });
        return;
      }
      case 'heat': {
        const { area } = effect;
        const shape =
          'shapes' in area
            ? this.volumesOf(caster, area, out.unit)
            : this.areaOf(caster, area, out.unit);
        if (!shape) return;
        move.dealt = true;
        const at: Physics.Vec3 = shape.kind === 'compound' ? shape.at : shape.base;
        createHeatFieldEntity(this.world, {
          at,
          region:
            shape.kind === 'compound' ? { ...shape, at: [0, 0, 0] } : { ...shape, base: [0, 0, 0] },
          temperature: effect.temperature,
          conductance: effect.conductance,
          seconds: effect.seconds,
        });
        return;
      }
      default:
        return;
    }
  }

  // The hit volumes about where their cast centers, turned as the caster faces, world units
  private volumesOf(
    caster: Entity,
    volumes: CastVolumes,
    unit: number,
  ): Physics.Volume.Compound | undefined {
    const center = castCenterOf(this.world, caster, volumes.center, this.centerScratch);
    const placement = caster
      .tryGetComponent(Transform3DComponent)
      ?.getWorldMatrix(this.casterScratch);
    if (!center || !placement) return undefined;
    const r = mat4.getRotation(quat.create(), placement);
    return {
      kind: 'compound',
      at: [center[0], center[1], center[2]],
      rotation: [r[0], r[1], r[2], r[3]],
      parts: volumes.shapes.map((shape) => partOf(shape, unit)),
    };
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

// A hit volume as a solid of a compound, world units
function partOf(shape: CastHitShape, unit: number): Physics.Volume.Part {
  const at: Physics.Vec3 = [shape.offset[0] * unit, shape.offset[1] * unit, shape.offset[2] * unit];
  const rotation = shape.rotation;
  switch (shape.shape) {
    case 'box':
      return {
        at,
        rotation,
        solid: {
          kind: 'box',
          size: [shape.size[0] * unit, shape.size[1] * unit, shape.size[2] * unit],
        },
      };
    case 'cylinder':
      return {
        at,
        rotation,
        solid: {
          kind: 'sector',
          radius: shape.radius * unit,
          inner: shape.inner * unit,
          height: shape.height * unit,
          angle: shape.angle === undefined ? undefined : (shape.angle * Math.PI) / 180,
        },
      };
    case 'sphere':
      return { at, rotation, solid: { kind: 'ball', radius: shape.radius * unit } };
  }
}
