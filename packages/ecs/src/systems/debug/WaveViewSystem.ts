import { WaveComponent, waveFront, waveSpeed } from '../../components/physics/WaveComponent';
import { WaveViewComponent } from '../../components/physics/WaveViewComponent';
import { Mesh3DComponent } from '../../components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { MaterialComponent } from '../../components/rendering/render/MaterialComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { rgba } from '../../utils/color';
import { tubeMesh } from './AirWaveViewSystem';
import { ball } from './StrikeViewSystem';

// Each medium's linear colour, its opacity while its medium moves at `full` m/s or more in it
// (slower, it fades with it)
const LOOK = {
  ground: { color: [0.85, 0.55, 0.3] as [number, number, number], opacity: 0.7, full: 1 },
  air: { color: [1.0, 0.8, 0.3] as [number, number, number], opacity: 0.3, full: 5 },
};
// Points along the ring a ground wave's front is drawn as
const SEGMENTS = 64;
// What the view puts on a wave to draw it, and takes off it again
const DRAWN = [
  Mesh3DComponent.componentName,
  MeshRenderComponent.componentName,
  MaterialComponent.componentName,
  WaveViewComponent.componentName,
];

/**
 * Shows the waves (WaveComponent), a debug view (DEBUG_VIEWS): each wave entity is drawn itself
 * where its front has run to, fading as its medium in it slows. A wave through the ground is the
 * ring on the ground its front is, as wide as its pulse (tint_shader inflates a mesh laid on the
 * ring, which widens every frame and so is laid anew, Mesh3DComponent.setMesh); a wave through
 * the air the dome its front is (a point-sized ball inflated to it). What draws it is put on the
 * wave and goes with it, and the view takes it off every wave as it goes (destroy).
 */
export class WaveViewSystem extends System {
  static readonly systemName = 'WaveViewSystem';

  constructor() {
    super(WaveViewSystem.systemName, SystemPriorities.WAVE_VIEW, 'render');
  }

  update(): void {
    const unit =
      this.world
        .getEntitiesWithComponents([WorldActionsComponent])[0]
        ?.tryGetComponent(WorldActionsComponent)?.unit ?? 1;
    for (const entity of this.world.getEntitiesWithComponents([
      WaveComponent,
      Transform3DComponent,
    ])) {
      const wave = entity.getComponent<WaveComponent>(WaveComponent.componentName);
      if (!entity.hasComponent(WaveViewComponent.componentName)) this.draw(entity, wave);
      const look = LOOK[wave.medium];
      const front = Math.max(waveFront(wave), wave.law.width) * unit;
      if (wave.medium === 'ground') {
        const ring: number[] = [];
        for (let i = 0; i <= SEGMENTS; i++) {
          const a = (2 * Math.PI * i) / SEGMENTS;
          ring.push(front * Math.cos(a), 0, front * Math.sin(a));
        }
        const { vertices, indices } = tubeMesh(ring);
        entity
          .getComponent<Mesh3DComponent>(Mesh3DComponent.componentName)
          .setMesh(vertices, indices);
      }
      const { material } = entity.getComponent<MaterialComponent>(MaterialComponent.componentName);
      material.shaderParams = {
        color: look.color,
        opacity: look.opacity * Math.min(1, waveSpeed(wave) / look.full),
        inflate: wave.medium === 'ground' ? (wave.law.width / 2) * unit : front,
      };
    }
  }

  destroy(): void {
    for (const entity of this.world.getEntitiesWithComponents([WaveViewComponent])) {
      for (const name of DRAWN) entity.removeComponent(name);
    }
  }

  private draw(entity: Entity, wave: WaveComponent): void {
    const world = this.world;
    const { vertices, indices } =
      wave.medium === 'ground' ? { vertices: [], indices: [] } : ball(0);
    entity.addComponent(
      world.createComponent(Mesh3DComponent, { descriptor: { type: 'mesh', vertices, indices } }),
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
          uniformBufferId: `wave_${entity.id}`,
          shaderParams: {},
        },
      }),
    );
    entity.addComponent(
      world.createComponent<WaveViewComponent, typeof WaveViewComponent>(
        WaveViewComponent,
        undefined,
      ),
    );
  }
}
