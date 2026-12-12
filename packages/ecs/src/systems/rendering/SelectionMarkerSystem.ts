import { vec3 } from 'gl-matrix';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SelectionMarkerComponent } from '../../components/rendering/SelectionMarkerComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';
import { systemBundle, type SystemBundle } from '../../core/ecs/SystemBundle';
import { entityWorldBox } from '../../utils/worldBounds';

export const SELECTION_MARKERS = 'selectionMarkers';

/**
 * The bounds outlines as a debug bundle (World.addSystems / removeSystems under
 * SELECTION_MARKERS): added with the first outline (entities/selection.ts showBounds), it removes
 * itself once none is left, so nothing of it runs while nothing is outlined.
 */
export function selectionMarkerSystems(): SystemBundle {
  return systemBundle(SELECTION_MARKERS, [new SelectionMarkerSystem()]);
}

/**
 * Lays each selection marker (SelectionMarkerComponent), a unit wire box, over its target's
 * world bounds as they are this frame, after everything that moves or poses the target; a
 * target without bounds leaves its marker hidden.
 */
export class SelectionMarkerSystem extends System {
  private readonly min = vec3.create();
  private readonly max = vec3.create();

  constructor() {
    super('SelectionMarkerSystem', SystemPriorities.SELECTION_MARKER, 'render', {
      clock: 'presentation',
    });
  }

  update(): void {
    const { min, max } = this;
    const markers = this.world.getEntitiesWithComponents([SelectionMarkerComponent]);
    if (markers.length === 0) {
      this.world.removeSystems(SELECTION_MARKERS);
      return;
    }
    for (const marker of markers) {
      const { target } = marker.getComponent<SelectionMarkerComponent>(
        SelectionMarkerComponent.componentName,
      );
      const render = marker.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName);
      const entity = this.world.getEntityById(target);
      render.visible = entity !== undefined && entityWorldBox(entity, min, max);
      if (!render.visible) continue;
      const transform = marker.getComponent<Transform3DComponent>(
        Transform3DComponent.componentName,
      );
      transform.setPosition([(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]);
      transform.setScale([max[0] - min[0], max[1] - min[1], max[2] - min[2]]);
    }
  }

  destroy(): void {
    for (const marker of this.world.getEntitiesWithComponents([SelectionMarkerComponent])) {
      this.world.removeEntity(marker);
    }
  }
}
