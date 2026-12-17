import { RigidPropsComponent } from '@ecs/components/physics/RigidPropsComponent';
import { InstanceRenderComponent } from '@ecs/components/rendering/InstanceRenderComponent';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import type { Entity } from '@ecs/core/ecs/Entity';
import { System } from '@ecs/core/ecs/System';
import { Scope } from '@ecs/core/spatial/Scope';
import { retirePropsAt } from '@ecs/entities/rigidProps';
import { PropWorldSystem } from '@ecs/systems/physics/props/main/PropWorldSystem';
import { POSE_FLOATS } from '@ecs/systems/physics/props/protocol';
import { encodeInstanceEmission, MESH_INSTANCE, MESH_INSTANCE_FLOATS } from '@renderer/frame/types';
import type { Air } from '../air/air';
import { createBody } from '../core/body';
import type { Vec3 } from '../core/geometry';
import { incandescence, type Rgb } from '../render/glow';
import { compositionColor } from '../render/looks';
import { PROP_ROW, type PropStore } from '../world/props';
import { type ActingHeat, actingHeat, type BathSource, heatReaches } from './heat';
import { ReactionMediumComponent } from './ReactionMediumComponent';
import { ReactivePropsComponent } from './ReactivePropsComponent';

// m: the ground is divided into cells this wide to say where a flame warms
const WARM_CELL = 0.25;
// W/m²: a flame's radiation warms what it falls on in earnest where it is at least this strong,
// about what the sun gives; further out a prop is left as it is
const WARMING_FLUX = 1000;
// K: a prop this close to the air around it, with nothing burning, has cooled
const COOLED = 5;
// The darkest a prop is drawn: no tint at all is read as none set
const DARKEST = 0.02;
const CELL_OFFSET = 32768;

// Whether the point `at` (metres) lies in the air's grid
function withinAir(air: Air, at: readonly [number, number, number]): boolean {
  const cells = [air.nx, air.ny, air.nz];
  for (let k = 0; k < 3; k++) {
    const along = (at[k] - air.origin[k]) / air.cellSize;
    if (along < 0 || along >= cells[k]) return false;
  }
  return true;
}

function cellOf(x: number, z: number, size: number): number {
  return (Math.floor(x / size) + CELL_OFFSET) * 65536 + (Math.floor(z / size) + CELL_OFFSET);
}

// No cell of the ground
const NOWHERE: ReadonlySet<number> = new Set();

// A field of loose props as one update works on it
interface Field {
  entity: Entity;
  props: ReactivePropsComponent;
  rigid: RigidPropsComponent;
  carriers: PropStore;
  // The props' poses as the simulation's last result left them, world units
  poses: Float32Array;
}

// What the flames of one cell of the ground send out together
interface Glow {
  // W radiated, and the same times where each flame stands (world units)
  radiated: number;
  x: number;
  z: number;
  // World units: the widest of the flames
  diameter: number;
}

/**
 * Makes the loose props heat reaches react (ReactivePropsComponent), each as a carrier of its
 * own (world/props.ts): a body of the prop's matter in the upright box the prop takes where it
 * lies. A prop begins to react where heat laid in the scene (HeatFieldComponent) reaches it, or
 * where the flames of the props burning near it warm the ground in earnest; the flames of one
 * cell of the ground count as one fire there, so that many small flames wake what one as strong
 * as all of them would. Each update the reacting props are laid where they are and given the heat
 * laid there, drawn by what they held when they were last stepped (darker as they char, glowing
 * as they are hot), those that burnt away taken out of the world, and one that has cooled out
 * of every fire's reach reacts no more: what it holds is kept for the next time. So what reacts
 * is the props in and about the fires, however many lie in the field. Only props within the
 * scene's grid of air react: without one nothing does. With no heat laid and no prop reacting
 * it does nothing.
 *
 * It tells the store what happens to the props and reads only what it last reported, never
 * what the props hold now: they may be stepped elsewhere.
 */
export class ReactivePropsSystem extends System {
  static readonly systemName = 'ReactivePropsSystem';

  // Where the heat laid in the scene and the fires reach this update, world units
  private readonly reached = new Scope();

  constructor() {
    super(ReactivePropsSystem.systemName, SystemPriorities.REACTION_PROPS, 'logic');
  }

  update(deltaTime: number): void {
    const scene = this.world
      .getEntitiesWithComponents([ReactionMediumComponent])[0]
      ?.tryGetComponent(ReactionMediumComponent);
    // Matter reacts where the scene's air is simulated, and nowhere else
    if (!scene?.air) return;
    const entities = this.world.getEntitiesWithComponents([
      ReactivePropsComponent,
      RigidPropsComponent,
      InstanceRenderComponent,
    ]) as Entity[];
    const heats = actingHeat(this.world);
    const span = scene.paused ? 0 : deltaTime * scene.timeScale;
    let reacting = 0;
    for (const entity of entities) {
      const props = entity.getComponent<ReactivePropsComponent>(
        ReactivePropsComponent.componentName,
      );
      reacting += props.reacting.size + (props.carriers?.burnt.length ?? 0);
    }
    // Coarse probe: nothing is hot and nothing reacts
    if (heats.length === 0 && reacting === 0) return;
    const fields: Field[] = [];
    for (const entity of entities) {
      const props = entity.getComponent<ReactivePropsComponent>(
        ReactivePropsComponent.componentName,
      );
      const rigid = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
      const poses = rigid.field?.to;
      if (!poses) {
        this.drop(props);
        continue;
      }
      const carriers = scene.reactions.props(entity.id, scene.rules, props.matter);
      // Another store (the scene's reactions are others, or its rules) knows nothing of these props
      if (props.carriers !== carriers) {
        props.reacting.clear();
        props.parked.clear();
        props.fresh = [];
        props.carriers = carriers;
      }
      carriers.ambient = scene.medium.temperature;
      fields.push({ entity, props, rigid, carriers, poses });
    }
    for (const field of fields) {
      this.retire(field);
      this.leave(field);
    }
    // What the props are told and drawn by changes only from step to step, but for the heat laid
    // among them: it counts by the second
    if (!fields.some(({ carriers }) => carriers.listening)) {
      if (heats.length === 0) return;
      this.reached.clear();
      this.reach(heats);
      for (const field of fields) {
        for (const index of field.props.reacting.keys()) this.heat(field, index, heats, span);
        this.wake(scene, scene.air, field, heats, span, NOWHERE);
      }
      return;
    }
    const glows = new Map<number, Glow>();
    for (const field of fields) {
      this.follow(scene, scene.air, field, heats, span, glows);
    }
    const { reached } = this;
    const warm = warmed(scene, glows, reached.clear());
    this.reach(heats);
    for (const field of fields) {
      this.settle(scene, field, heats, warm);
      this.wake(scene, scene.air, field, heats, span, warm);
    }
  }

  private reach(heats: readonly ActingHeat[]): void {
    for (const { low, high } of heats) {
      this.reached.box(low[0], low[1], low[2], high[0], high[1], high[2]);
    }
  }

  // The carriers go with the reactions: the props stay as they are drawn
  destroy(): void {
    for (const entity of this.world.getEntitiesWithComponents([ReactivePropsComponent])) {
      this.drop(entity.getComponent<ReactivePropsComponent>(ReactivePropsComponent.componentName));
    }
  }

  // An update cut short may have left the props and their store disagreeing: every field starts
  // over with no prop reacting, what its props were heated to lost
  recover(): void {
    for (const entity of this.world.getEntitiesWithComponents([ReactivePropsComponent])) {
      const props = entity.getComponent<ReactivePropsComponent>(
        ReactivePropsComponent.componentName,
      );
      this.drop(props);
      props.parked.clear();
    }
  }

  private drop(props: ReactivePropsComponent): void {
    props.reacting.clear();
    props.carriers?.clear();
  }

  // Takes the props that burnt away out of the world
  private retire(field: Field): void {
    const { props, carriers } = field;
    const gone = carriers.burnt;
    if (gone.length === 0) return;
    for (const index of gone) props.reacting.delete(index);
    const world = this.world.getSystem<PropWorldSystem>(
      PropWorldSystem.systemName,
      SystemPriorities.RENDER,
    );
    if (world) retirePropsAt(world, field.entity, gone);
    gone.length = 0;
  }

  // Lets go of the props that left the world, with what they held: a prop's index may be another's
  // by the next update
  private leave({ props, rigid, carriers }: Field): void {
    for (const held of [props.parked, props.reacting]) {
      for (const index of held.keys()) {
        if (!rigid.props[index].dormant) continue;
        carriers.discard(index);
        held.delete(index);
      }
    }
  }

  // Lets go of the props that left the air, lays every other reacting prop where
  // it is with the heat laid there, and adds the burning ones' flames to the fires of their cells
  private follow(
    scene: ReactionMediumComponent,
    air: Air,
    field: Field,
    heats: readonly ActingHeat[],
    span: number,
    glows: Map<number, Glow>,
  ): void {
    const { props, rigid, carriers } = field;
    const { unit, offset } = scene.placement;
    const at: Vec3 = [0, 0, 0];
    const size = WARM_CELL * unit;
    for (const index of props.reacting.keys()) {
      placeOf(scene, field, index, at);
      if (!withinAir(air, at)) {
        carriers.park(index);
        props.parked.add(index);
        props.reacting.delete(index);
        continue;
      }
      this.lay(scene, field, index, heats, span);
      const row = carriers.rowOf(index);
      if (row < 0) continue;
      const { rows } = carriers;
      const radiated = rows[row + PROP_ROW.radiated];
      if (!(rows[row + PROP_ROW.power] > 0) || !(radiated > 0)) continue;
      const x = offset[0] + rows[row + PROP_ROW.x] * unit;
      const z = offset[2] + rows[row + PROP_ROW.z] * unit;
      const cell = cellOf(x, z, size);
      let glow = glows.get(cell);
      if (!glow) glows.set(cell, (glow = { radiated: 0, x: 0, z: 0, diameter: 0 }));
      glow.radiated += radiated;
      glow.x += x * radiated;
      glow.z += z * radiated;
      glow.diameter = Math.max(glow.diameter, rows[row + PROP_ROW.diameter] * unit);
    }
  }

  // Draws each reacting prop by what it held when it last reported, and has those that have
  // cooled out of every fire's reach react no more
  private settle(
    scene: ReactionMediumComponent,
    field: Field,
    heats: readonly ActingHeat[],
    warm: ReadonlySet<number>,
  ): void {
    const { entity, props, rigid, carriers, poses } = field;
    const batches = entity.getComponent<InstanceRenderComponent>(
      InstanceRenderComponent.componentName,
    ).batches;
    const { rules, medium } = scene;
    const size = WARM_CELL * scene.placement.unit;
    const place: [number, number, number] = [0, 0, 0];
    const told = carriers.rows;
    for (const [index, since] of props.reacting) {
      const row = carriers.rowOf(index);
      if (row < 0 || !(told[row + PROP_ROW.mass] > 0)) continue;
      const prop = rigid.props[index];
      const temperature = told[row + PROP_ROW.temperature];
      const { records } = batches[prop.kind];
      if (records.kind === 'upload') {
        const color = compositionColor(rules, {
          phaseMass: told.subarray(row + PROP_ROW.phases, row + carriers.stride),
        });
        const glow = incandescence(temperature);
        const fresh = this.fresh(scene, props, prop.kind);
        records.data.set(
          encodeInstanceEmission(
            Math.max(color[0] / fresh[0] + glow[0], DARKEST),
            Math.max(color[1] / fresh[1] + glow[1], DARKEST),
            Math.max(color[2] / fresh[2] + glow[2], DARKEST),
          ),
          rigid.slots[index] * MESH_INSTANCE_FLOATS + MESH_INSTANCE.params + 2,
        );
      }
      if (
        // Of what it was given since, the report says nothing
        carriers.reported < since ||
        told[row + PROP_ROW.power] > 0 ||
        !(Math.abs(temperature - medium.temperature) < COOLED)
      ) {
        continue;
      }
      const at = index * POSE_FLOATS;
      place[0] = poses[at];
      place[1] = poses[at + 1];
      place[2] = poses[at + 2];
      if (
        warm.has(cellOf(place[0], place[2], size)) ||
        heats.some((heat) => heatReaches(heat, place))
      ) {
        continue;
      }
      carriers.park(index);
      props.parked.add(index);
      props.reacting.delete(index);
    }
  }

  // Has the field's props that heat reaches now react
  private wake(
    scene: ReactionMediumComponent,
    air: Air,
    field: Field,
    heats: readonly ActingHeat[],
    span: number,
    warm: ReadonlySet<number>,
  ): void {
    const { reached } = this;
    if (reached.count === 0) return;
    const { props, rigid, carriers, poses } = field;
    const size = WARM_CELL * scene.placement.unit;
    const place: [number, number, number] = [0, 0, 0];
    const at: Vec3 = [0, 0, 0];
    const { items, count } = rigid.field!.places.select(reached);
    for (let n = 0; n < count; n++) {
      const index = items[n];
      const prop = rigid.props[index];
      if (!props.matter[prop.kind] || prop.dormant || props.reacting.has(index)) continue;
      const row = index * POSE_FLOATS;
      place[0] = poses[row];
      place[1] = poses[row + 1];
      place[2] = poses[row + 2];
      if (
        !warm.has(cellOf(place[0], place[2], size)) &&
        !heats.some((heat) => heatReaches(heat, place))
      ) {
        continue;
      }
      placeOf(scene, field, index, at);
      if (!withinAir(air, at)) continue;
      // A sheet: its matter and its surface go as its size squared
      carriers.enter(index, prop.kind, (prop.scale ?? 1) ** 2);
      props.parked.delete(index);
      props.reacting.set(index, carriers.applied);
      this.lay(scene, field, index, heats, span);
    }
  }

  // Lays a reacting prop in the upright box it takes where it lies, with `span` s of the heat there:
  // the hottest of the heats, which laid over one another are one body of hot gas
  private lay(
    scene: ReactionMediumComponent,
    field: Field,
    index: number,
    heats: readonly ActingHeat[],
    span: number,
  ): void {
    const { rigid, carriers, poses } = field;
    const { unit, offset } = scene.placement;
    const prop = rigid.props[index];
    const { halfExtents } = rigid.kinds[prop.kind];
    const scale = prop.scale ?? 1;
    const at = index * POSE_FLOATS;
    const place: [number, number, number] = [poses[at], poses[at + 1], poses[at + 2]];
    // The box its own, turned as it lies, reaches along each axis of the world; one that draws
    // nothing has no rotation to read
    const half: Vec3 = [0, 0, 0];
    if (poses[at + 7] > 0) {
      const x = poses[at + 3];
      const y = poses[at + 4];
      const z = poses[at + 5];
      const w = poses[at + 6];
      const [a, b, c] = halfExtents;
      half[0] =
        scale *
        (Math.abs(1 - 2 * (y * y + z * z)) * a +
          Math.abs(2 * (x * y - w * z)) * b +
          Math.abs(2 * (x * z + w * y)) * c);
      half[1] =
        scale *
        (Math.abs(2 * (x * y + w * z)) * a +
          Math.abs(1 - 2 * (x * x + z * z)) * b +
          Math.abs(2 * (y * z - w * x)) * c);
      half[2] =
        scale *
        (Math.abs(2 * (x * z - w * y)) * a +
          Math.abs(2 * (y * z + w * x)) * b +
          Math.abs(1 - 2 * (x * x + y * y)) * c);
    }
    carriers.place(
      index,
      (place[0] - offset[0]) / unit,
      (place[1] - offset[1]) / unit - half[1],
      (place[2] - offset[2]) / unit,
      2 * half[0],
      2 * half[1],
      2 * half[2],
    );
    this.heat(field, index, heats, span);
  }

  // Gives a reacting prop `span` s of the heat laid where it lies: the hottest of the heats, which
  // laid over one another are one body of hot gas
  private heat(
    { carriers, poses }: Field,
    index: number,
    heats: readonly ActingHeat[],
    span: number,
  ): void {
    if (heats.length === 0 || !(span > 0)) return;
    const at = index * POSE_FLOATS;
    const place: [number, number, number] = [poses[at], poses[at + 1], poses[at + 2]];
    let hottest: BathSource | undefined;
    for (const heat of heats) {
      if (!heatReaches(heat, place)) continue;
      if (!hottest || heat.source.temperature > hottest.temperature) hottest = heat.source;
    }
    if (hottest) {
      carriers.heat(index, hottest.temperature, hottest.conductance, span);
    }
  }

  // A kind's colour before anything burnt, in the scene's air
  private fresh(scene: ReactionMediumComponent, props: ReactivePropsComponent, kind: number): Rgb {
    const known = props.fresh[kind];
    if (known) return known;
    const matter = props.matter[kind]!;
    const color = compositionColor(
      scene.rules,
      createBody(scene.rules, {
        parts: matter.parts,
        temperature: scene.medium.temperature,
        area: matter.area,
      }),
    );
    props.fresh[kind] = color;
    return color;
  }
}

// Where a prop of the field is, in the scene's metres
function placeOf(scene: ReactionMediumComponent, field: Field, index: number, into: Vec3): void {
  const { unit, offset } = scene.placement;
  const at = index * POSE_FLOATS;
  into[0] = (field.poses[at] - offset[0]) / unit;
  into[1] = (field.poses[at + 1] - offset[1]) / unit;
  into[2] = (field.poses[at + 2] - offset[2]) / unit;
}

// The cells of the ground the fires warm in earnest: each cell's flames as one fire where they
// stand together, out to where its radiation thins to WARMING_FLUX. Added to `scope`, the columns
// over them
function warmed(
  scene: ReactionMediumComponent,
  glows: ReadonlyMap<number, Glow>,
  scope: Scope,
): Set<number> {
  const warm = new Set<number>();
  const { unit } = scene.placement;
  const size = WARM_CELL * unit;
  for (const glow of glows.values()) {
    const x = glow.x / glow.radiated;
    const z = glow.z / glow.radiated;
    const reach =
      Math.sqrt(glow.radiated / (4 * Math.PI * WARMING_FLUX)) * unit + glow.diameter / 2;
    const first = Math.floor((x - reach) / size);
    const firstZ = Math.floor((z - reach) / size);
    const last = Math.floor((x + reach) / size);
    const lastZ = Math.floor((z + reach) / size);
    scope.columns(first * size, firstZ * size, (last + 1) * size, (lastZ + 1) * size);
    for (let cx = first; cx <= last; cx++) {
      for (let cz = firstZ; cz <= lastZ; cz++) {
        warm.add((cx + CELL_OFFSET) * 65536 + (cz + CELL_OFFSET));
      }
    }
  }
  return warm;
}
