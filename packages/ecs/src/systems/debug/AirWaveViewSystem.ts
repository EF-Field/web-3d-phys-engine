import type { Vertex3D } from '@renderer/geometry/types';
import { vec3 } from 'gl-matrix';
import { AirWaveComponent } from '../../components/physics/AirWaveComponent';
import { AirWaveViewComponent } from '../../components/physics/AirWaveViewComponent';
import { Mesh3DComponent } from '../../components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { MaterialComponent } from '../../components/rendering/render/MaterialComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { VisibilityParentComponent } from '../../components/rendering/VisibilityParentComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { rgba } from '../../utils/color';

// Linear colours of a wave as thrown and once it has turned back off the ground, and its opacity
// as thrown: it thins as its air spreads over a wider section, (r₀ / r)²
const THROWN: [number, number, number] = [0.35, 0.65, 1.0];
const BOUNCED: [number, number, number] = [1.0, 0.45, 0.1];
const OPACITY = 0.35;
// Vertices around the tube, and on each end cap from its rim to its pole
const AROUND = 16;
const CAP = 4;

/**
 * Shows the air waves (AirWaveComponent), a debug view (DEBUG_VIEWS): a tube along each wave's arc as thick as
 * it is (tint_shader inflates a mesh laid on the arc by its radius), blue as thrown and orange
 * once it has turned back off the ground, fading as it widens. The tube belongs to its wave and
 * goes with it, and every tube goes with the view (destroy). Nothing of a wave is drawn otherwise:
 * it is air.
 */
export class AirWaveViewSystem extends System {
  static readonly systemName = 'AirWaveViewSystem';

  constructor() {
    super(AirWaveViewSystem.systemName, SystemPriorities.AIR_WAVE_VIEW, 'render');
  }

  update(): void {
    const unit =
      this.world
        .getEntitiesWithComponents([WorldActionsComponent])[0]
        ?.tryGetComponent(WorldActionsComponent)?.unit ?? 1;
    for (const entity of this.world.getEntitiesWithComponents([
      AirWaveComponent,
      Transform3DComponent,
    ])) {
      const wave = entity.getComponent<AirWaveComponent>(AirWaveComponent.componentName);
      const { position } = entity.getComponent<Transform3DComponent>(
        Transform3DComponent.componentName,
      );
      let view = entity.tryGetComponent(AirWaveViewComponent);
      if (!view) {
        const created = this.world.createComponent<
          AirWaveViewComponent,
          typeof AirWaveViewComponent
        >(AirWaveViewComponent, undefined);
        created.tube = this.tubeOf(entity, wave, unit);
        created.thrownRadius = wave.radius;
        entity.addComponent(created);
        view = created;
      }
      const { tube } = view;
      if (!tube) continue;
      const { material } = tube.getComponent<MaterialComponent>(MaterialComponent.componentName);
      material.shaderParams = {
        color: wave.bounced > 0 ? BOUNCED : THROWN,
        opacity: OPACITY * (view.thrownRadius / wave.radius) ** 2,
        inflate: wave.radius * unit,
      };
      tube
        .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
        .setPosition([position[0], position[1], position[2]]);
    }
  }

  destroy(): void {
    for (const entity of this.world.getEntitiesWithComponents([AirWaveViewComponent])) {
      const { tube } = entity.getComponent<AirWaveViewComponent>(
        AirWaveViewComponent.componentName,
      );
      if (tube) this.world.removeEntity(tube);
      entity.removeComponent(AirWaveViewComponent.componentName);
    }
  }

  // The wave's tube: a mesh laid on its arc (world units, about its anchor) with outward normals,
  // its own material, so its thickness and look are its alone
  private tubeOf(wave: Entity, component: AirWaveComponent, unit: number): Entity {
    const world = this.world;
    const tube = world.createEntity('object');
    tube.setLabel('airWaveView');
    const { vertices, indices } = tubeMesh(Array.from(component.arc, (value) => value * unit));
    tube.addComponent(
      world.createComponent(Mesh3DComponent, { descriptor: { type: 'mesh', vertices, indices } }),
    );
    tube.addComponent(
      world.createComponent(Transform3DComponent, {
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
      }),
    );
    tube.addComponent(world.createComponent(MeshRenderComponent, {}));
    tube.addComponent(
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
          uniformBufferId: `airWave_${tube.id}`,
          shaderParams: {},
        },
      }),
    );
    tube.addComponent(world.createComponent(VisibilityParentComponent, { parent: wave.id }));
    world.addEntity(tube);
    return tube;
  }
}

/**
 * A tube of no thickness along the line through `line` (x y z per point): rings of vertices on
 * each point, with their normals pointing out from it, and a dome of them on each end. Moving
 * every vertex out along its normal by r makes it a tube of radius r with round ends.
 */
export function tubeMesh(line: ArrayLike<number>): { vertices: Vertex3D[]; indices: number[] } {
  const points: vec3[] = [];
  for (let i = 0; i + 2 < line.length; i += 3) {
    const point = vec3.fromValues(line[i], line[i + 1], line[i + 2]);
    if (points.length === 0 || vec3.distance(point, points[points.length - 1]) > 0) {
      points.push(point);
    }
  }
  const vertices: Vertex3D[] = [];
  const indices: number[] = [];
  if (points.length < 2) return { vertices, indices };
  const tangents = points.map((_, i) =>
    vec3.normalize(
      vec3.create(),
      vec3.subtract(
        vec3.create(),
        points[Math.min(i + 1, points.length - 1)],
        points[Math.max(i - 1, 0)],
      ),
    ),
  );
  // A frame carried along the line by parallel transport, so the rings do not twist
  const side = perpendicular(tangents[0]);
  const ring = (center: vec3, tangent: vec3, normal: vec3): void => {
    const binormal = vec3.cross(vec3.create(), tangent, normal);
    for (let k = 0; k < AROUND; k++) {
      const angle = (2 * Math.PI * k) / AROUND;
      const out = vec3.scaleAndAdd(
        vec3.create(),
        vec3.scale(vec3.create(), normal, Math.cos(angle)),
        binormal,
        Math.sin(angle),
      );
      vertices.push({
        position: [center[0], center[1], center[2]],
        normal: [out[0], out[1], out[2]],
      });
    }
  };
  const join = (a: number, b: number): void => {
    for (let k = 0; k < AROUND; k++) {
      const next = (k + 1) % AROUND;
      indices.push(a + k, b + k, b + next, a + k, b + next, a + next);
    }
  };
  // A dome on an end, `toward` the way out of the tube, from the end's ring to its pole
  const cap = (center: vec3, toward: vec3, normal: vec3, rim: number): void => {
    let previous = rim;
    for (let level = 1; level < CAP; level++) {
      const lean = (Math.PI / 2) * (level / CAP);
      const binormal = vec3.cross(vec3.create(), toward, normal);
      const start = vertices.length;
      for (let k = 0; k < AROUND; k++) {
        const angle = (2 * Math.PI * k) / AROUND;
        const around = vec3.scaleAndAdd(
          vec3.create(),
          vec3.scale(vec3.create(), normal, Math.cos(angle)),
          binormal,
          Math.sin(angle),
        );
        const out = vec3.scaleAndAdd(
          vec3.create(),
          vec3.scale(vec3.create(), around, Math.cos(lean)),
          toward,
          Math.sin(lean),
        );
        vertices.push({
          position: [center[0], center[1], center[2]],
          normal: [out[0], out[1], out[2]],
        });
      }
      join(previous, start);
      previous = start;
    }
    const pole = vertices.length;
    vertices.push({
      position: [center[0], center[1], center[2]],
      normal: [toward[0], toward[1], toward[2]],
    });
    for (let k = 0; k < AROUND; k++)
      indices.push(previous + k, pole, previous + ((k + 1) % AROUND));
  };
  const normals: vec3[] = [];
  let normal = side;
  points.forEach((point, i) => {
    if (i > 0) normal = transported(normal, tangents[i - 1], tangents[i]);
    normals.push(normal);
    ring(point, tangents[i], normal);
    if (i > 0) join((i - 1) * AROUND, i * AROUND);
  });
  const last = points.length - 1;
  cap(points[last], tangents[last], normals[last], last * AROUND);
  // The start's dome faces back along the line
  const back = vec3.negate(vec3.create(), tangents[0]);
  const mirrored = vec3.negate(vec3.create(), normals[0]);
  const rim = vertices.length;
  ring(points[0], back, mirrored);
  cap(points[0], back, mirrored, rim);
  return { vertices, indices };
}

function perpendicular(axis: vec3): vec3 {
  const other = Math.abs(axis[1]) < 0.9 ? vec3.fromValues(0, 1, 0) : vec3.fromValues(1, 0, 0);
  return vec3.normalize(vec3.create(), vec3.cross(vec3.create(), axis, other));
}

// `normal`, perpendicular to `from`, turned with the line from `from` to `to`
function transported(normal: vec3, from: vec3, to: vec3): vec3 {
  const axis = vec3.cross(vec3.create(), from, to);
  const sin = vec3.length(axis);
  if (!(sin > 0)) return normal;
  const turned = vec3.create();
  const cos = vec3.dot(from, to);
  vec3.scale(axis, axis, 1 / sin);
  // Rodrigues: n cosθ + (k × n) sinθ + k (k·n)(1 − cosθ)
  vec3.scale(turned, normal, cos);
  vec3.scaleAndAdd(turned, turned, vec3.cross(vec3.create(), axis, normal), sin);
  vec3.scaleAndAdd(turned, turned, axis, vec3.dot(axis, normal) * (1 - cos));
  return vec3.normalize(turned, turned);
}
