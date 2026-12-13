import { Physics } from '@physics';
import { ForceFieldComponent } from '../../components/physics/ForceFieldComponent';
import {
  type ForceFieldPart,
  ForceFieldViewComponent,
} from '../../components/physics/ForceFieldViewComponent';
import { Mesh3DComponent } from '../../components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { MaterialComponent } from '../../components/rendering/render/MaterialComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { forceFieldSource } from '../../entities/areaEffects/forceField';
import type { AnyMesh3DShapeDescriptor } from '@renderer/geometry/types';
import { rgba } from '../../utils/color';

// The star a source is drawn as: its halo's linear colour, its core's radiance in whites, its
// core's radius in metres and how many of those the halo reaches
const COLOR: [number, number, number] = [0.55, 0.75, 1.0];
const INTENSITY = 8;
const RADIUS = 0.05;
const REACH = 5;
// The ring at the edge of a field's region: its tube's radius as a part of the ring's
const TUBE = 0.004;
// Linear colours and opacities of the ring and of the shell
const TINT: Record<'reach' | 'hold', { color: [number, number, number]; opacity: number }> = {
  reach: { color: [0.55, 0.75, 1.0], opacity: 0.5 },
  hold: { color: [1.0, 0.6, 0.2], opacity: 0.02 },
};

const PARTS = ['source', 'reach', 'hold'] as const;

/**
 * Shows the force fields with a radial law, a debug view (DEBUG_VIEWS), acting or between their
 * pulses, wherever what they gathered has come to rest: a small star on the source, a level ring
 * about it at the edge of a ball region — how far the field reaches, so two rings that cross are
 * two fields that overlap — and, of a law that falls off, the shell within which it beats
 * gravity, where it lifts what it reaches. Counted anew each frame, so it follows fields that
 * move, come and go. What it drew goes with it (destroy).
 */
export class ForceFieldViewSystem extends System {
  static readonly systemName = 'ForceFieldViewSystem';

  constructor() {
    super(ForceFieldViewSystem.systemName, SystemPriorities.FORCE_FIELD_VIEW, 'render');
  }

  update(): void {
    const unit =
      this.world
        .getEntitiesWithComponents([WorldActionsComponent])[0]
        ?.tryGetComponent(WorldActionsComponent)?.unit ?? 1;
    // Where each part is and how large, world units; a part a field has none of is left out
    const wanted: Record<ForceFieldPart, [Physics.Vec3, number][]> = {
      source: [],
      reach: [],
      hold: [],
    };
    for (const entity of this.world.getEntitiesWithComponents([
      ForceFieldComponent,
      Transform3DComponent,
    ])) {
      const { law, region } = entity.getComponent<ForceFieldComponent>(
        ForceFieldComponent.componentName,
      );
      if (law.kind !== 'radial') continue;
      const at = forceFieldSource(entity);
      wanted.source.push([at, RADIUS * REACH * unit]);
      if (region.kind === 'sphere') wanted.reach.push([at, region.radius]);
      const hold = Physics.Field.reach(law, Physics.const.GRAVITY);
      if (Number.isFinite(hold) && hold > 0) wanted.hold.push([at, hold * unit]);
    }
    const drawn: Record<ForceFieldPart, Entity[]> = { source: [], reach: [], hold: [] };
    for (const entity of this.world.getEntitiesWithComponents([ForceFieldViewComponent])) {
      const { part } = entity.getComponent<ForceFieldViewComponent>(
        ForceFieldViewComponent.componentName,
      );
      drawn[part].push(entity);
    }
    for (const part of PARTS) {
      while (drawn[part].length > wanted[part].length) this.world.removeEntity(drawn[part].pop()!);
      while (drawn[part].length < wanted[part].length) drawn[part].push(this.draw(part));
      wanted[part].forEach(([at, size], i) => {
        const transform = drawn[part][i].getComponent<Transform3DComponent>(
          Transform3DComponent.componentName,
        );
        transform.setPosition(at);
        transform.setScale([size, size, size]);
      });
    }
  }

  destroy(): void {
    for (const entity of this.world.getEntitiesWithComponents([ForceFieldViewComponent])) {
      this.world.removeEntity(entity);
    }
  }

  // A part of radius one, to be placed and scaled to its size
  private draw(part: ForceFieldPart): Entity {
    const world = this.world;
    const entity = world.createEntity('object');
    entity.setLabel('forceFieldView');
    const descriptor: AnyMesh3DShapeDescriptor =
      part === 'reach'
        ? {
            type: 'torus',
            params: { radius: 1, minorRadius: TUBE, segments: 128, minorSegments: 8 },
          }
        : { type: 'sphere', params: { radius: 1, segments: 32 } };
    entity.addComponent(world.createComponent(Mesh3DComponent, { descriptor }));
    entity.addComponent(
      world.createComponent(Transform3DComponent, {
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
      }),
    );
    entity.addComponent(
      world.createComponent(MeshRenderComponent, { visible: true, castShadow: false }),
    );
    entity.addComponent(
      world.createComponent(MaterialComponent, {
        material: {
          albedo: rgba('#ffffff'),
          metallic: 0,
          roughness: 1,
          emissive: rgba('#000000'),
          emissiveIntensity: 0,
          alphaMode: 'blend',
          materialType: 'normal',
          uniformBufferId: `forceField_${entity.id}`,
          ...(part === 'source'
            ? {
                customShaderId: 'star_shader',
                shaderParams: { color: COLOR, intensity: INTENSITY, core: 1 / REACH },
              }
            : { customShaderId: 'tint_shader', shaderParams: { ...TINT[part], inflate: 0 } }),
        },
      }),
    );
    entity.addComponent(world.createComponent(ForceFieldViewComponent, { part }));
    world.addEntity(entity);
    return entity;
  }
}
