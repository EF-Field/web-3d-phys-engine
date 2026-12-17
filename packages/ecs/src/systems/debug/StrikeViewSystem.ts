import type { Vertex3D } from '@renderer/geometry/types';
import type { Physics } from '@physics';
import { mat4, quat, vec3 } from 'gl-matrix';
import {
  CastEffectsComponent,
  type CastHitShape,
} from '../../components/combat/CastEffectsComponent';
import { WaveComponent } from '../../components/physics/WaveComponent';
import { Mesh3DComponent } from '../../components/physics/mesh/Mesh3DComponent';
import {
  type Quat,
  type StrikeCategory,
  StrikeTraceComponent,
  type StrikeVolume,
} from '../../components/physics/StrikeTraceComponent';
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
import { arcOf } from '../physics/props/facts/facts';
import type { SweepInput } from '../physics/props/protocol';

// Linear colours and opacities when new: a blade's swept slab, a kick's column, a blast as it
// sets off and as far as it runs, a move's hit area by its data, and one placed on what the data
// does not name
const SWEEP: [number, number, number] = [1.0, 0.25, 0.1];
const HIT_AREA: [number, number, number] = [0.2, 1.0, 0.35];
const HIT_AREA_UNKNOWN: [number, number, number] = [0.9, 0.3, 1.0];
const HIT_AREA_OPACITY = 0.15;
const KICK: [number, number, number] = [1.0, 0.8, 0.1];
const BLAST: [number, number, number] = [0.2, 0.8, 1.0];
const SWEEP_OPACITY = 0.35;
const KICK_OPACITY = 0.25;
const BLAST_OPACITY = 0.2;
const BLAST_REACH_OPACITY = 0.05;
// Segments around a cylinder and a ball, and from a ball's pole to pole
const AROUND = 24;
const DOWN = 12;

/**
 * What the strike view shows, kept by whoever switches it, so it outlives the view: the
 * categories hidden, and the seconds a volume stays drawn, fading.
 */
export interface StrikeViewOptions {
  hidden: Set<StrikeCategory>;
  fade: number;
}

/**
 * Draws, of the categories not hidden (StrikeCategory), every volume a strike acts on the props
 * with as the prop simulation takes it (PropActionSystem's actions): each part of a blade's
 * sweep (arcOf) as the slab it passes through — the quad between the blade's ends then and now,
 * as thick as the blade — each kick's column and each blast's ball as it sets off and as far as
 * it runs — and the hit areas the moves' data gives (CastEffect `hitArea`), placed on their
 * caster as they open. Each stays where it was dealt, fading out over the options' `fade`
 * seconds, so a swing leaves its trail in the world. What it drew goes with it (destroy).
 */
export class StrikeViewSystem extends System {
  static readonly systemName = 'StrikeViewSystem';

  constructor(private readonly options: StrikeViewOptions) {
    super(StrikeViewSystem.systemName, SystemPriorities.STRIKE_VIEW, 'render');
  }

  private readonly placement = mat4.create();
  private readonly turn = quat.create();
  private readonly at = vec3.create();

  update(deltaTime: number): void {
    for (const entity of this.world.getEntitiesWithComponents([StrikeTraceComponent])) {
      const trace = entity.getComponent<StrikeTraceComponent>(StrikeTraceComponent.componentName);
      trace.age += deltaTime;
      if (this.options.hidden.has(trace.category) || trace.age >= this.options.fade) {
        this.world.removeEntity(entity);
        continue;
      }
      const { material } = entity.getComponent<MaterialComponent>(MaterialComponent.componentName);
      material.shaderParams = {
        ...material.shaderParams,
        opacity: trace.opacity * (1 - trace.age / this.options.fade),
      };
    }
    this.showHitAreas();
    const actions = this.world.getSystem<PropActionSystem>(
      PropActionSystem.systemName,
      SystemPriorities.PROP_ACTIONS,
    )?.actions;
    if (!actions) return;
    if (!this.options.hidden.has('sweep')) {
      for (const sweep of actions.sweeps) this.extendTrail(sweep);
    }
    for (const { region } of actions.kicks) {
      for (const shape of tracesOf(region)) this.show(shape, 'kick', KICK, KICK_OPACITY);
    }
    this.showBlasts();
  }

  // The waves set off this frame (none older than nothing): how wide and how far they run
  private showBlasts(): void {
    const unit =
      this.world
        .getEntitiesWithComponents([WorldActionsComponent])[0]
        ?.tryGetComponent(WorldActionsComponent)?.unit ?? 1;
    for (const entity of this.world.getEntitiesWithComponents([
      WaveComponent,
      Transform3DComponent,
    ])) {
      const wave = entity.getComponent<WaveComponent>(WaveComponent.componentName);
      if (wave.age > 0) continue;
      const { position } = entity.getComponent<Transform3DComponent>(
        Transform3DComponent.componentName,
      );
      const center: Vec3 = [position[0], position[1], position[2]];
      for (const [radius, opacity] of [
        [wave.law.width, BLAST_OPACITY],
        [wave.reach, BLAST_REACH_OPACITY],
      ]) {
        this.show({ kind: 'ball', center, radius: radius * unit }, 'blast', BLAST, opacity);
      }
    }
  }

  destroy(): void {
    for (const entity of this.world.getEntitiesWithComponents([StrikeTraceComponent])) {
      this.world.removeEntity(entity);
    }
  }

  // The hit areas of the moves opened since the last frame, on their casters as they stand now
  private showHitAreas(): void {
    const unit =
      this.world
        .getEntitiesWithComponents([WorldActionsComponent])[0]
        ?.tryGetComponent(WorldActionsComponent)?.unit ?? 1;
    for (const caster of this.world.getEntitiesWithComponents([
      CastEffectsComponent,
      Transform3DComponent,
    ])) {
      const casts = caster.getComponent<CastEffectsComponent>(CastEffectsComponent.componentName);
      for (const move of casts.active) {
        if (move.effect.kind !== 'hitArea' || move.dealt) continue;
        move.dealt = true;
        caster
          .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
          .getWorldMatrix(this.placement);
        for (const shape of move.effect.shapes) this.showHitShape(shape, unit);
      }
    }
  }

  // A hit shape on the caster placed in `placement`
  private showHitShape(shape: CastHitShape, unit: number): void {
    const { at, turn } = this;
    mat4.getRotation(turn, this.placement);
    vec3.transformQuat(at, vec3.scale(at, shape.offset as vec3, unit), turn);
    const origin = mat4.getTranslation(vec3.create(), this.placement);
    vec3.add(at, at, origin);
    const place: Vec3 = [at[0], at[1], at[2]];
    const rotation = quat.multiply(quat.create(), turn, shape.rotation as quat);
    const turned: Quat = [rotation[0], rotation[1], rotation[2], rotation[3]];
    const color = shape.known ? HIT_AREA : HIT_AREA_UNKNOWN;
    const category: StrikeCategory = shape.known ? 'hitArea' : 'hitAreaUnknown';
    switch (shape.shape) {
      case 'box':
        this.show(
          {
            kind: 'box',
            center: place,
            rotation: turned,
            size: [shape.size[0] * unit, shape.size[1] * unit, shape.size[2] * unit],
          },
          category,
          color,
          HIT_AREA_OPACITY,
        );
        return;
      case 'cylinder':
        this.show(
          {
            kind: 'cylinder',
            base: place,
            rotation: turned,
            radius: shape.radius * unit,
            inner: shape.inner * unit,
            height: shape.height * unit,
            angle: shape.angle === undefined ? undefined : (shape.angle * Math.PI) / 180,
          },
          category,
          color,
          HIT_AREA_OPACITY,
        );
        return;
      case 'sphere':
        this.show(
          { kind: 'ball', center: place, radius: shape.radius * unit },
          category,
          color,
          HIT_AREA_OPACITY,
        );
    }
  }

  /**
   * Leaves `volume` drawn in the world as one of `category`, `color` and `opacity` when new,
   * fading over the options' `fade`.
   */
  show(
    volume: StrikeVolume,
    category: StrikeCategory,
    color: [number, number, number],
    opacity: number,
  ): void {
    if (this.options.hidden.has(category)) return;
    switch (volume.kind) {
      case 'slab':
        this.trace(volume, category, slab(...volume.corners), color, opacity, volume.thickness);
        return;
      case 'box':
        this.trace(
          volume,
          category,
          placed(box(volume.size), volume.center, volume.rotation),
          color,
          opacity,
          0,
        );
        return;
      case 'cylinder': {
        const { radius, inner, height, angle } = volume;
        const mesh = cylinder(radius, inner, height, angle ?? 2 * Math.PI);
        this.trace(volume, category, placed(mesh, volume.base, volume.rotation), color, opacity, 0);
        return;
      }
      case 'ball':
        this.trace(
          volume,
          category,
          placed(ball(volume.radius), volume.center, [0, 0, 0, 1]),
          color,
          opacity,
          0,
        );
    }
  }

  // A blade's sweep this frame joins the trail of its strike, one mesh for all of it, its slabs
  // as thick as the blade was as each was swept
  private extendTrail(sweep: SweepInput): void {
    let trail = this.world
      .getEntitiesWithComponents([StrikeTraceComponent])
      .find(
        (entity) =>
          entity.getComponent<StrikeTraceComponent>(StrikeTraceComponent.componentName).strike ===
          sweep.strike,
      );
    const mesh = trail?.getComponent<Mesh3DComponent>(Mesh3DComponent.componentName).descriptor;
    const vertices: Vertex3D[] = mesh?.type === 'mesh' ? [...mesh.vertices] : [];
    const indices: number[] = mesh?.type === 'mesh' ? [...(mesh.indices ?? [])] : [];
    for (const { before, from, to, radius } of arcOf(sweep)) {
      const part = slab(
        [before[0], before[1], before[2]],
        [before[3], before[4], before[5]],
        to,
        from,
      );
      const k = vertices.length;
      for (const v of part.vertices) {
        const [x, y, z] = v.position;
        const [nx, ny, nz] = v.normal ?? [0, 0, 0];
        vertices.push({ ...v, position: [x + nx * radius, y + ny * radius, z + nz * radius] });
      }
      for (const i of part.indices) indices.push(k + i);
    }
    if (!trail) {
      const [a, b, c, d] = vertices.slice(0, 4).map((v) => v.position as Vec3);
      const made = this.trace(
        { kind: 'slab', corners: [a, b, c, d], thickness: sweep.radius },
        'sweep',
        { vertices, indices },
        SWEEP,
        SWEEP_OPACITY,
        0,
      );
      if (made) {
        made.getComponent<StrikeTraceComponent>(StrikeTraceComponent.componentName).strike =
          sweep.strike;
      }
      return;
    }
    trail.getComponent<Mesh3DComponent>(Mesh3DComponent.componentName).setMesh(vertices, indices);
    trail.getComponent<StrikeTraceComponent>(StrikeTraceComponent.componentName).age = 0;
  }

  // A volume left in the world, drawn as `mesh` (world units) in `color`, `opacity` when new, every
  // vertex moved out along its normal by `inflate`
  private trace(
    volume: StrikeVolume,
    category: StrikeCategory,
    mesh: { vertices: Vertex3D[]; indices: number[] },
    color: [number, number, number],
    opacity: number,
    inflate: number,
  ): Entity | undefined {
    if (mesh.indices.length === 0) return undefined;
    const world = this.world;
    const entity = world.createEntity('object');
    entity.setLabel('strikeTrace');
    entity.addComponent(
      world.createComponent(Mesh3DComponent, {
        descriptor: { type: 'mesh', vertices: mesh.vertices, indices: mesh.indices },
      }),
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
          uniformBufferId: `strikeTrace_${entity.id}`,
          shaderParams: { color, opacity, inflate },
        },
      }),
    );
    entity.addComponent(world.createComponent(StrikeTraceComponent, { volume, category, opacity }));
    world.addEntity(entity);
    return entity;
  }
}

function vertex(position: Vec3 | vec3, normal: Vec3 | vec3): Vertex3D {
  return {
    position: [position[0], position[1], position[2]],
    normal: [normal[0], normal[1], normal[2]],
    uv: [0, 0],
  };
}

/**
 * The quad a, b, c, d (in order around it) as a closed slab of no thickness: its two faces with
 * normals out of either side, and its rim, whose vertices take the normals of either face, so
 * moving every vertex out along its normal by r makes a slab 2r thick.
 */
function slab(a: Vec3, b: Vec3, c: Vec3, d: Vec3): { vertices: Vertex3D[]; indices: number[] } {
  const corners = [a, b, c, d].map((p) => vec3.fromValues(p[0], p[1], p[2]));
  const normal = vec3.cross(
    vec3.create(),
    vec3.subtract(vec3.create(), corners[2], corners[0]),
    vec3.subtract(vec3.create(), corners[3], corners[1]),
  );
  if (vec3.length(normal) < 1e-12) {
    // No hull (the blade still, or moved along itself): a slab on the blade, facing any way
    const along = vec3.subtract(vec3.create(), corners[1], corners[0]);
    vec3.cross(
      normal,
      along,
      Math.abs(along[1]) < 0.9 * vec3.length(along) ? [0, 1, 0] : [1, 0, 0],
    );
    if (vec3.length(normal) < 1e-12) vec3.set(normal, 0, 1, 0);
  }
  vec3.normalize(normal, normal);
  const back = vec3.negate(vec3.create(), normal);
  const vertices: Vertex3D[] = [];
  const indices: number[] = [];
  const quad = (p: vec3, q: vec3, r: vec3, s: vec3, np: vec3, nq: vec3, nr: vec3, ns: vec3) => {
    const k = vertices.length;
    vertices.push(vertex(p, np), vertex(q, nq), vertex(r, nr), vertex(s, ns));
    indices.push(k, k + 1, k + 2, k, k + 2, k + 3);
  };
  const [p0, p1, p2, p3] = corners;
  quad(p0, p1, p2, p3, normal, normal, normal, normal);
  quad(p3, p2, p1, p0, back, back, back, back);
  for (let i = 0; i < 4; i++) {
    const p = corners[i];
    const q = corners[(i + 1) % 4];
    quad(p, q, q, p, normal, normal, back, back);
  }
  return { vertices, indices };
}

type Mesh = { vertices: Vertex3D[]; indices: number[] };

// `mesh` turned by `rotation` and moved to `at`
function placed(mesh: Mesh, at: Vec3, rotation: Quat): Mesh {
  const turn = quat.fromValues(...rotation);
  const p = vec3.create();
  for (const vertex of mesh.vertices) {
    vec3.transformQuat(p, vertex.position as vec3, turn);
    vertex.position = [p[0] + at[0], p[1] + at[1], p[2] + at[2]];
    if (vertex.normal) {
      vec3.transformQuat(p, vertex.normal as vec3, turn);
      vertex.normal = [p[0], p[1], p[2]];
    }
  }
  return mesh;
}

// Adds the quad p q r s (in order around it) facing `normal`
function quadOf(mesh: Mesh, p: Vec3, q: Vec3, r: Vec3, s: Vec3, normal: Vec3): void {
  const k = mesh.vertices.length;
  mesh.vertices.push(vertex(p, normal), vertex(q, normal), vertex(r, normal), vertex(s, normal));
  mesh.indices.push(k, k + 1, k + 2, k, k + 2, k + 3);
}

// A box spanning `size` about the origin
function box(size: Vec3): Mesh {
  const mesh: Mesh = { vertices: [], indices: [] };
  const [x, y, z] = [size[0] / 2, size[1] / 2, size[2] / 2];
  const c = (i: number): Vec3 => [i & 1 ? x : -x, i & 2 ? y : -y, i & 4 ? z : -z];
  quadOf(mesh, c(1), c(3), c(7), c(5), [1, 0, 0]);
  quadOf(mesh, c(0), c(4), c(6), c(2), [-1, 0, 0]);
  quadOf(mesh, c(2), c(6), c(7), c(3), [0, 1, 0]);
  quadOf(mesh, c(0), c(1), c(5), c(4), [0, -1, 0]);
  quadOf(mesh, c(4), c(5), c(7), c(6), [0, 0, 1]);
  quadOf(mesh, c(0), c(2), c(3), c(1), [0, 0, -1]);
  return mesh;
}

// A cylinder standing on the origin, `height` tall up +y, between `inner` and `radius` round, the
// sector of it `angle` radians wide about +z
function cylinder(radius: number, inner: number, height: number, angle: number): Mesh {
  const mesh: Mesh = { vertices: [], indices: [] };
  const whole = angle >= 2 * Math.PI - 1e-6;
  const steps = Math.max(2, Math.ceil((AROUND * angle) / (2 * Math.PI)));
  const at = (r: number, t: number, y: number): Vec3 => [r * Math.sin(t), y, r * Math.cos(t)];
  for (let i = 0; i < steps; i++) {
    const t0 = -angle / 2 + (angle * i) / steps;
    const t1 = -angle / 2 + (angle * (i + 1)) / steps;
    const mid = (t0 + t1) / 2;
    const out: Vec3 = [Math.sin(mid), 0, Math.cos(mid)];
    quadOf(
      mesh,
      at(radius, t0, 0),
      at(radius, t1, 0),
      at(radius, t1, height),
      at(radius, t0, height),
      out,
    );
    if (inner > 0) {
      const back: Vec3 = [-out[0], 0, -out[2]];
      quadOf(
        mesh,
        at(inner, t1, 0),
        at(inner, t0, 0),
        at(inner, t0, height),
        at(inner, t1, height),
        back,
      );
    }
    quadOf(
      mesh,
      at(inner, t0, height),
      at(radius, t0, height),
      at(radius, t1, height),
      at(inner, t1, height),
      [0, 1, 0],
    );
    quadOf(
      mesh,
      at(inner, t1, 0),
      at(radius, t1, 0),
      at(radius, t0, 0),
      at(inner, t0, 0),
      [0, -1, 0],
    );
  }
  if (!whole) {
    for (const t of [-angle / 2, angle / 2]) {
      const side: Vec3 = t < 0 ? [-Math.cos(t), 0, Math.sin(t)] : [Math.cos(t), 0, -Math.sin(t)];
      quadOf(
        mesh,
        at(inner, t, 0),
        at(radius, t, 0),
        at(radius, t, height),
        at(inner, t, height),
        side,
      );
    }
  }
  return mesh;
}

// A ball about the origin, `radius` round
export function ball(radius: number): Mesh {
  const vertices: Vertex3D[] = [];
  const indices: number[] = [];
  for (let j = 0; j <= DOWN; j++) {
    const phi = (j / DOWN) * Math.PI;
    for (let i = 0; i <= AROUND; i++) {
      const theta = (i / AROUND) * 2 * Math.PI;
      const n: Vec3 = [
        Math.sin(phi) * Math.cos(theta),
        Math.cos(phi),
        Math.sin(phi) * Math.sin(theta),
      ];
      vertices.push(vertex([radius * n[0], radius * n[1], radius * n[2]], n));
    }
  }
  const row = AROUND + 1;
  for (let j = 0; j < DOWN; j++) {
    for (let i = 0; i < AROUND; i++) {
      const k = j * row + i;
      indices.push(k, k + row, k + row + 1, k, k + row + 1, k + 1);
    }
  }
  return { vertices, indices };
}

// A volume as traces draw it, a compound's one for each of its solids; a capsule has no trace
// of its own
function tracesOf(region: Physics.Volume.Shape): StrikeVolume[] {
  switch (region.kind) {
    case 'cylinder':
      return [
        {
          kind: 'cylinder',
          base: [...region.base],
          rotation: [0, 0, 0, 1],
          radius: region.radius,
          inner: 0,
          height: region.height,
        },
      ];
    case 'sphere':
      return [{ kind: 'ball', center: [...region.center], radius: region.radius }];
    case 'box':
      return [
        {
          kind: 'box',
          center: [...region.center],
          rotation: [0, 0, 0, 1],
          size: [...region.size],
        },
      ];
    case 'compound':
      return region.parts.map(({ at, rotation, solid }): StrikeVolume => {
        const place = vec3.transformQuat(vec3.create(), at, region.rotation);
        vec3.add(place, place, region.at);
        const turn = quat.multiply(quat.create(), region.rotation, rotation);
        const center: Vec3 = [place[0], place[1], place[2]];
        const turned: [number, number, number, number] = [turn[0], turn[1], turn[2], turn[3]];
        switch (solid.kind) {
          case 'box':
            return { kind: 'box', center, rotation: turned, size: [...solid.size] };
          case 'sector':
            return {
              kind: 'cylinder',
              base: center,
              rotation: turned,
              radius: solid.radius,
              inner: solid.inner,
              height: solid.height,
              angle: solid.angle,
            };
          case 'ball':
            return { kind: 'ball', center, radius: solid.radius };
        }
      });
    case 'capsule':
      return [];
  }
}
