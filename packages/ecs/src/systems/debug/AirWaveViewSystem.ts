import type { Vertex3D } from '@renderer/geometry/types';
import { vec3 } from 'gl-matrix';
import { AirWaveComponent } from '../../components/physics/AirWaveComponent';
import { AirWaveViewComponent } from '../../components/physics/AirWaveViewComponent';
import { Mesh3DComponent } from '../../components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { MaterialComponent } from '../../components/rendering/render/MaterialComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { rgba } from '../../utils/color';

// A blade's linear colour, and its opacity as thrown: it fades as its speed does
const COLOR: [number, number, number] = [0.35, 0.65, 1.0];
const OPACITY = 0.5;
// Vertices around the tube, and on each end cap from its rim to its pole
const AROUND = 16;
const CAP = 4;
// What the view puts on a wave to draw it, and takes off it again
const DRAWN = [
  Mesh3DComponent.componentName,
  MeshRenderComponent.componentName,
  MaterialComponent.componentName,
  AirWaveViewComponent.componentName,
];

/**
 * Shows the air blades (AirWaveComponent), a debug view (DEBUG_VIEWS): each blade entity is drawn
 * itself, as its crescent about its arc, blue, fading as its speed does. What draws it is put on the wave and goes with it, and the view takes it off every wave
 * as it goes (destroy). Nothing of a wave is drawn otherwise: it is air.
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
      if (!entity.hasComponent(AirWaveViewComponent.componentName)) this.draw(entity, wave, unit);
      const { material } = entity.getComponent<MaterialComponent>(MaterialComponent.componentName);
      material.shaderParams = {
        color: COLOR,
        opacity: OPACITY * Math.sqrt(wave.energy / wave.thrownEnergy),
        inflate: 0,
      };
    }
  }

  destroy(): void {
    for (const entity of this.world.getEntitiesWithComponents([AirWaveViewComponent])) {
      for (const name of DRAWN) entity.removeComponent(name);
    }
  }

  // Draws the wave itself: a mesh laid on its arc (world units, about its anchor, where the wave
  // stands) with outward normals, its own material, so its thickness and look are its alone
  private draw(wave: Entity, component: AirWaveComponent, unit: number): void {
    const world = this.world;
    const { vertices, indices } = tubeMesh(
      Array.from(component.arc, (value) => value * unit),
      Array.from(component.radii, (value) => value * unit),
    );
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
          uniformBufferId: `airWave_${wave.id}`,
          shaderParams: {},
        },
      }),
    );
    wave.addComponent(
      world.createComponent<AirWaveViewComponent, typeof AirWaveViewComponent>(
        AirWaveViewComponent,
        undefined,
      ),
    );
  }
}

/**
 * A tube along the line through `line` (x y z per point): rings of vertices about each point,
 * with their normals pointing out from it, and a dome of them on each end. Without `radii` it
 * has no thickness, its vertices on the line: moving every vertex out along its normal by r
 * makes it a tube of radius r with round ends. With them (one a point) the rings stand that far
 * out.
 */
export function tubeMesh(
  line: ArrayLike<number>,
  radii?: ArrayLike<number>,
): { vertices: Vertex3D[]; indices: number[] } {
  const points: vec3[] = [];
  const reach: number[] = [];
  for (let i = 0; i + 2 < line.length; i += 3) {
    const point = vec3.fromValues(line[i], line[i + 1], line[i + 2]);
    if (points.length === 0 || vec3.distance(point, points[points.length - 1]) > 0) {
      points.push(point);
      reach.push(radii ? radii[i / 3] : 0);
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
  const ring = (center: vec3, tangent: vec3, normal: vec3, r: number): void => {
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
        position: [center[0] + out[0] * r, center[1] + out[1] * r, center[2] + out[2] * r],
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
  const cap = (center: vec3, toward: vec3, normal: vec3, rim: number, r: number): void => {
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
          position: [center[0] + out[0] * r, center[1] + out[1] * r, center[2] + out[2] * r],
          normal: [out[0], out[1], out[2]],
        });
      }
      join(previous, start);
      previous = start;
    }
    const pole = vertices.length;
    vertices.push({
      position: [center[0] + toward[0] * r, center[1] + toward[1] * r, center[2] + toward[2] * r],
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
    ring(point, tangents[i], normal, reach[i]);
    if (i > 0) join((i - 1) * AROUND, i * AROUND);
  });
  const last = points.length - 1;
  cap(points[last], tangents[last], normals[last], last * AROUND, reach[last]);
  // The start's dome faces back along the line
  const back = vec3.negate(vec3.create(), tangents[0]);
  const mirrored = vec3.negate(vec3.create(), normals[0]);
  const rim = vertices.length;
  ring(points[0], back, mirrored, reach[0]);
  cap(points[0], back, mirrored, rim, reach[0]);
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
