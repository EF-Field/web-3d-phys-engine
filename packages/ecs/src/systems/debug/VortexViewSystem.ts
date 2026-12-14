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
import { sweptVortex, VORTEX_END, vortexEnergy, vortexTurning } from '../physics/vortex';
import { tubeMesh } from './AirWaveViewSystem';

// The ring's linear colour, and its opacity while its energy is at least FULL J: under it the
// ring fades as the log of it, gone as the vortex falls apart (VORTEX_END)
const COLOR: [number, number, number] = [0.45, 1.0, 0.75];
const OPACITY = 0.6;
const FULL = 10;
// m: the ring is drawn at least this thick, its core being far thinner as it is shed
const THINNEST = 0.03;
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
 * back along their far ends — as thick as its core has spread, and no thinner than THINNEST
 * (tint_shader inflates a mesh laid on the ring), fading as its energy runs out. Its rungs grow as the blade sheds and ride the air, so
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
      const { core } = vortexTurning(swept, cell);
      const energy = vortexEnergy(swept, cell, unit);
      if (!entity.hasComponent(VortexViewComponent.componentName)) this.draw(entity);
      const ring = ringOf(vortex);
      const { vertices, indices } = tubeMesh(ring);
      entity
        .getComponent<Mesh3DComponent>(Mesh3DComponent.componentName)
        .setMesh(vertices, indices);
      const { material } = entity.getComponent<MaterialComponent>(MaterialComponent.componentName);
      material.shaderParams = {
        color: COLOR,
        opacity:
          OPACITY *
          Math.min(1, Math.max(0, Math.log(energy / VORTEX_END) / Math.log(FULL / VORTEX_END))),
        inflate: Math.max(core, THINNEST) * unit,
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
