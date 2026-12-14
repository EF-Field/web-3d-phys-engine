import { BlastWaveComponent, blastFront } from '../../components/physics/BlastWaveComponent';
import { BlastWaveViewComponent } from '../../components/physics/BlastWaveViewComponent';
import { Mesh3DComponent } from '../../components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { MaterialComponent } from '../../components/rendering/render/MaterialComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { rgba } from '../../utils/color';
import { ball } from './StrikeViewSystem';

// The front's linear colour, and its opacity while the shell is no wider than the blast: past
// that its push spreads over the wider front, and it fades with it
const COLOR: [number, number, number] = [1.0, 0.8, 0.3];
const OPACITY = 0.3;
// What the view puts on a blast wave to draw it, and takes off it again
const DRAWN = [
  Mesh3DComponent.componentName,
  MeshRenderComponent.componentName,
  MaterialComponent.componentName,
  BlastWaveViewComponent.componentName,
];

/**
 * Shows the blast waves (BlastWaveComponent), a debug view (DEBUG_VIEWS): each wave entity is
 * drawn itself, as the sphere its front has run out to (tint_shader inflates a point-sized ball to
 * the front), fading as the front widens past the blast. What draws it is put on the wave and goes
 * with it, and the view takes it off every wave as it goes (destroy).
 */
export class BlastWaveViewSystem extends System {
  static readonly systemName = 'BlastWaveViewSystem';

  constructor() {
    super(BlastWaveViewSystem.systemName, SystemPriorities.BLAST_WAVE_VIEW, 'render');
  }

  update(): void {
    const unit =
      this.world
        .getEntitiesWithComponents([WorldActionsComponent])[0]
        ?.tryGetComponent(WorldActionsComponent)?.unit ?? 1;
    for (const entity of this.world.getEntitiesWithComponents([
      BlastWaveComponent,
      Transform3DComponent,
    ])) {
      const wave = entity.getComponent<BlastWaveComponent>(BlastWaveComponent.componentName);
      if (!entity.hasComponent(BlastWaveViewComponent.componentName)) this.draw(entity);
      const front = blastFront(wave);
      const { material } = entity.getComponent<MaterialComponent>(MaterialComponent.componentName);
      material.shaderParams = {
        color: COLOR,
        opacity: OPACITY * Math.min(1, wave.radius / Math.max(front, wave.radius)),
        inflate: Math.max(front, wave.radius) * unit,
      };
    }
  }

  destroy(): void {
    for (const entity of this.world.getEntitiesWithComponents([BlastWaveViewComponent])) {
      for (const name of DRAWN) entity.removeComponent(name);
    }
  }

  private draw(wave: Entity): void {
    const world = this.world;
    const { vertices, indices } = ball(0);
    wave.addComponent(
      world.createComponent(Mesh3DComponent, { descriptor: { type: 'mesh', vertices, indices } }),
    );
    wave.addComponent(
      world.createComponent(MeshRenderComponent, { visible: true, castShadow: false }),
    );
    wave.addComponent(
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
          uniformBufferId: `blastWave_${wave.id}`,
          shaderParams: {},
        },
      }),
    );
    wave.addComponent(
      world.createComponent<BlastWaveViewComponent, typeof BlastWaveViewComponent>(
        BlastWaveViewComponent,
        undefined,
      ),
    );
  }
}
