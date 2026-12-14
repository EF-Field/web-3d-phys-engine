import { Physics } from '@physics';
import { AirFlowComponent } from '../../components/physics/AirFlowComponent';
import { Mesh3DComponent } from '../../components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { VortexComponent } from '../../components/physics/VortexComponent';
import { VortexViewComponent } from '../../components/physics/VortexViewComponent';
import { WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { MaterialComponent } from '../../components/rendering/render/MaterialComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { rgba } from '../../utils/color';
import { sweptVortex, vortexTurning } from '../physics/vortex';
import { tubeMesh } from './AirWaveViewSystem';

// The ring's linear colour, and its opacity while its fastest air is at least FULL m/s: slower,
// it fades with it, gone at the speed a vortex is taken to have spread into the air
const COLOR: [number, number, number] = [0.45, 1.0, 0.75];
const OPACITY = 0.4;
const FULL = 5;
// What the view puts on a vortex to draw it, and takes off it again
const DRAWN = [
  Mesh3DComponent.componentName,
  MeshRenderComponent.componentName,
  MaterialComponent.componentName,
  VortexViewComponent.componentName,
];

/**
 * Shows the vortices the blades shed (VortexComponent), a debug view (DEBUG_VIEWS): each vortex
 * entity is drawn itself, as the ring its loops leave between them — along the rungs' near ends,
 * back along their far ends — as thick as its core has spread (tint_shader inflates a mesh laid
 * on the ring), fading as its air slows. Its rungs grow as the blade sheds and ride the air, so
 * the ring is laid anew every frame (Mesh3DComponent.setMesh). What draws it is put on the vortex
 * and goes with it, and the view takes it off every vortex as it goes (destroy).
 */
export class VortexViewSystem extends System {
  static readonly systemName = 'VortexViewSystem';

  constructor() {
    super(VortexViewSystem.systemName, SystemPriorities.VORTEX_VIEW, 'render');
  }

  update(): void {
    const unit =
      this.world
        .getEntitiesWithComponents([WorldActionsComponent])[0]
        ?.tryGetComponent(WorldActionsComponent)?.unit ?? 1;
    const field = this.world
      .getEntitiesWithComponents([AirFlowComponent])[0]
      ?.tryGetComponent(AirFlowComponent)?.field;
    // Metres: the cells of the grid that carries the air, none without one
    const cell = field ? field.cellSize : Infinity;
    for (const entity of this.world.getEntitiesWithComponents([
      VortexComponent,
      Transform3DComponent,
    ])) {
      const vortex = entity.getComponent<VortexComponent>(VortexComponent.componentName);
      const swept = sweptVortex(vortex);
      if (!swept) continue;
      const { core, circulation } = vortexTurning(swept, cell);
      if (!entity.hasComponent(VortexViewComponent.componentName)) this.draw(entity);
      const ring = ringOf(vortex);
      const { vertices, indices } = tubeMesh(ring);
      entity
        .getComponent<Mesh3DComponent>(Mesh3DComponent.componentName)
        .setMesh(vertices, indices);
      const peak = Physics.Fluid.Vortex.peakSpeed(circulation, core);
      const { material } = entity.getComponent<MaterialComponent>(MaterialComponent.componentName);
      material.shaderParams = {
        color: COLOR,
        opacity: OPACITY * Math.min(1, peak / FULL),
        inflate: core * unit,
      };
    }
  }

  destroy(): void {
    for (const entity of this.world.getEntitiesWithComponents([VortexViewComponent])) {
      for (const name of DRAWN) entity.removeComponent(name);
    }
  }

  private draw(vortex: Entity): void {
    const world = this.world;
    vortex.addComponent(
      world.createComponent(Mesh3DComponent, {
        descriptor: { type: 'mesh', vertices: [], indices: [] },
      }),
    );
    vortex.addComponent(
      world.createComponent(MeshRenderComponent, { visible: true, castShadow: false }),
    );
    vortex.addComponent(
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
          uniformBufferId: `vortex_${vortex.id}`,
          shaderParams: {},
        },
      }),
    );
    vortex.addComponent(
      world.createComponent<VortexViewComponent, typeof VortexViewComponent>(
        VortexViewComponent,
        undefined,
      ),
    );
  }
}

// The ring about what a vortex's loops swept: out along the near ends of its rungs, back along
// their far ends, closed where it began (x y z a point, relative to its entity)
function ringOf(vortex: VortexComponent): number[] {
  const { root, tip } = vortex;
  const ring: number[] = [];
  for (let i = 0; i + 2 < root.length; i += 3) ring.push(root[i], root[i + 1], root[i + 2]);
  for (let i = tip.length - 3; i >= 0; i -= 3) ring.push(tip[i], tip[i + 1], tip[i + 2]);
  ring.push(root[0], root[1], root[2]);
  return ring;
}
