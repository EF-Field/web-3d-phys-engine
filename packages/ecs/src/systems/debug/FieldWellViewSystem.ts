import { Physics } from '@physics';
import {
  type FieldWellPart,
  FieldWellViewComponent,
} from '../../components/physics/FieldWellViewComponent';
import { Mesh3DComponent } from '../../components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { MaterialComponent } from '../../components/rendering/render/MaterialComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import type { Vec3 } from '../../types/types';
import { rgba } from '../../utils/color';
import { PropActionSystem } from '../physics/PropActionSystem';
import { ball } from './StrikeViewSystem';

// Linear colours and opacities of a well's mark and of the calm about it
const LOOK: Record<FieldWellPart, { color: [number, number, number]; opacity: number }> = {
  well: { color: [1.0, 0.9, 0.2], opacity: 0.9 },
  calm: { color: [0.2, 0.9, 1.0], opacity: 0.3 },
};
// The radius of a well's mark, m
const MARK = 0.04;
// Of gravity: the calm is where the fields and gravity together accelerate less than this
const CALM = 0.1;
// m: the calm is drawn no further than this along a way the field hardly draws back along
const FARTHEST = 5;

/**
 * Shows where the force fields bring what they reach to rest, a debug view (DEBUG_VIEWS): a mark
 * on each well of the field the props lie in (PropActionSystem's holds, summed), and about it the
 * calm, the room where the fields and gravity together accelerate less than a tenth of gravity —
 * an ellipsoid, as the field is straight about the well: long where it draws back weakly, a
 * sliver where it draws back hard. Worked out anew each frame from the fields as they are, so it
 * follows fields that move, pulse, come and go. What it drew goes with it (destroy).
 */
export class FieldWellViewSystem extends System {
  static readonly systemName = 'FieldWellViewSystem';

  constructor() {
    super(FieldWellViewSystem.systemName, SystemPriorities.FIELD_WELL_VIEW, 'render');
  }

  update(): void {
    const holds = this.world.getSystem<PropActionSystem>(
      PropActionSystem.systemName,
      SystemPriorities.PROP_ACTIONS,
    )?.actions.holds;
    const unit =
      this.world
        .getEntitiesWithComponents([WorldActionsComponent])[0]
        ?.tryGetComponent(WorldActionsComponent)?.unit ?? 1;
    const gravity = Physics.const.GRAVITY * unit;
    const field = Physics.Field.sum(holds ?? []);
    const wells = Physics.Field.wells(field, gravity);
    const drawn: Record<FieldWellPart, Entity[]> = { well: [], calm: [] };
    for (const entity of this.world.getEntitiesWithComponents([FieldWellViewComponent])) {
      const { part } = entity.getComponent<FieldWellViewComponent>(
        FieldWellViewComponent.componentName,
      );
      drawn[part].push(entity);
    }
    for (const part of ['well', 'calm'] as const) {
      while (drawn[part].length > wells.length) this.world.removeEntity(drawn[part].pop()!);
      while (drawn[part].length < wells.length) drawn[part].push(this.draw(part));
    }
    const mark = MARK * unit;
    wells.forEach((well, i) => {
      place(drawn.well[i], well.at, UPRIGHT, [mark, mark, mark]);
      const { axes, reach } = Physics.Field.calm(field, well.at, CALM * gravity);
      const farthest = FARTHEST * unit;
      place(drawn.calm[i], well.at, axes, [
        Math.min(reach[0], farthest),
        Math.min(reach[1], farthest),
        Math.min(reach[2], farthest),
      ]);
    });
  }

  destroy(): void {
    for (const entity of this.world.getEntitiesWithComponents([FieldWellViewComponent])) {
      this.world.removeEntity(entity);
    }
  }

  // A ball of radius one, to be placed and stretched (place) into a part of a well
  private draw(part: FieldWellPart): Entity {
    const world = this.world;
    const entity = world.createEntity('object');
    entity.setLabel('fieldWellView');
    const { vertices, indices } = ball(1);
    entity.addComponent(
      world.createComponent(Mesh3DComponent, { descriptor: { type: 'mesh', vertices, indices } }),
    );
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
          customShaderId: 'tint_shader',
          uniformBufferId: `fieldWell_${entity.id}`,
          shaderParams: { ...LOOK[part], inflate: 0 },
        },
      }),
    );
    entity.addComponent(world.createComponent(FieldWellViewComponent, { part }));
    world.addEntity(entity);
    return entity;
  }
}

const UPRIGHT: [Vec3, Vec3, Vec3] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

// Puts a unit ball at `at`, stretched to `reach` along each of `axes`: the frame its own
// transform, left as it was made, is expressed in
function place(entity: Entity, at: Vec3, axes: [Vec3, Vec3, Vec3], reach: Vec3): void {
  const transform = entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName);
  const frame = (transform.parentMatrix ??= new Float32Array(16));
  for (let k = 0; k < 3; k++) {
    frame[k * 4] = axes[k][0] * reach[k];
    frame[k * 4 + 1] = axes[k][1] * reach[k];
    frame[k * 4 + 2] = axes[k][2] * reach[k];
    frame[k * 4 + 3] = 0;
  }
  frame[12] = at[0];
  frame[13] = at[1];
  frame[14] = at[2];
  frame[15] = 1;
}
