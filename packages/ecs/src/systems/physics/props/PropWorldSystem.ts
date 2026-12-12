import type { Physics } from '@physics';
import { encodeInstanceEmission, MESH_INSTANCE, MESH_INSTANCE_FLOATS } from '@renderer/frame/types';
import { AirFlowComponent, type AirFlowField } from '../../../components/physics/AirFlowComponent';
import { PhysicsZoneComponent } from '../../../components/physics/PhysicsZoneComponent';
import {
  SIMPLE_PHYSICS,
  SimplePhysicsComponent,
} from '../../../components/physics/SimplePhysicsComponent';
import { RigidPropsComponent } from '../../../components/physics/RigidPropsComponent';
import { InstanceRenderComponent } from '../../../components/rendering/InstanceRenderComponent';
import { SystemPriorities } from '../../../constants/systemPriorities';
import { System } from '../../../core/ecs/System';
import type { Vec3 } from '../../../types/types';
import { CollisionWorldSystem } from '../CollisionWorldSystem';
import { PropActionSystem } from '../PropActionSystem';
import type { PropBackend } from './backend';
import type { RegisteredField } from './registeredField';
import {
  emptyInput,
  fieldOutput,
  type FlowInput,
  flowBytes,
  type FlowViews,
  flowViews,
  outputBytes,
  type PropInput,
  type PropOutput,
  PropState,
  ROW_FLOATS,
  type ZoneInput,
} from './protocol';

// A pile's highlight (PropPileSettings.highlight): a prop's tint by its state
const TINTS: Record<number, [number, number]> = {
  [PropState.DORMANT]: encodeInstanceEmission(0, 0, 0),
  [PropState.MOVING]: encodeInstanceEmission(2.5, 0.25, 0.25),
  [PropState.ASLEEP]: encodeInstanceEmission(2.5, 2.2, 0.2),
  [PropState.PILED]: encodeInstanceEmission(0.2, 0.6, 2.5),
  [PropState.FLYING]: encodeInstanceEmission(1.6, 0.3, 2.5),
  [PropState.CLUSTERED]: encodeInstanceEmission(0.3, 2.4, 0.5),
};
const UNTINTED = encodeInstanceEmission(0, 0, 0);

/**
 * The main thread's side of the loose props' simulation, which runs elsewhere (PropBackend: a
 * worker). Each frame it gathers what changed — the static colliders and character bodies
 * (CollisionWorldSystem), the prop fields, props placed and retired, and what acts on them
 * (PropActionSystem) — into the next input, with the scene's simulated air and where each level
 * of physics holds (PhysicsZoneComponent) as they are when it goes, and sends it once the simulation is free; it never
 * waits for it. The props are drawn from the latest result: each field's instance records take
 * its props' poses as the simulation last wrote them, a frame behind. The simulation writes the
 * output only during a call, and the result is taken before the next call is sent.
 *
 * The backend is made in init and disposed in destroy.
 */
export class PropWorldSystem extends System {
  static readonly systemName = 'PropWorldSystem';

  private backend: PropBackend | undefined;
  private nextField = 0;
  private pending: PropInput = emptyInput();
  private running: Promise<void> | undefined;
  // The scene's air flow, and the buffer it is handed over in (kept while its grid keeps its size)
  private airFlow: AirFlowField | undefined;
  private flowBuffer: { buffer: SharedArrayBuffer; views: FlowViews; size: string } | undefined;
  private result: PropOutput | undefined;
  /**
   * Simulated seconds the props moved on by in the result taken this frame: a long call is
   * stepped only so far, so whatever feeds props in at a rate goes by it.
   */
  stepped = 0;
  // Milliseconds the simulation's last call took, all of it: what acts on the props and the steps
  callMs = 0;

  constructor(private readonly make: () => PropBackend) {
    super(PropWorldSystem.systemName, SystemPriorities.PROP_WORLD, 'render');
  }

  async init(): Promise<void> {
    const backend = this.make();
    await backend.init();
    this.backend = backend;
  }

  /** The backend the simulation runs on; undefined until init. */
  get simulation(): PropBackend | undefined {
    return this.backend;
  }

  update(deltaTime: number): void {
    this.take();
    const collision = this.world.getSystem<CollisionWorldSystem>(
      CollisionWorldSystem.systemName,
      this.priority,
    );
    const actions = this.world.getSystem<PropActionSystem>(
      PropActionSystem.systemName,
      this.priority,
    )?.actions;
    this.airFlow = this.world
      .getEntitiesWithComponents([AirFlowComponent])[0]
      ?.getComponent<AirFlowComponent>(AirFlowComponent.componentName).field;
    const input = this.pending;
    input.dt += deltaTime;
    this.syncFields();
    if (collision) {
      input.statics.push(...collision.staticChanges());
      input.pushers = collision.pushers();
    }
    if (actions) {
      input.wakes = actions.sources;
      input.blasts.push(...actions.blasts);
      input.kicks.push(...actions.kicks);
      input.sweeps.push(...actions.sweeps);
      input.holds = [...actions.holds];
      input.airWaves = [...actions.airWaves];
      input.strikes = [...actions.strikes];
    }
    this.send();
  }

  /** A field's id in the simulation; undefined until it is registered. */
  fieldId(component: RigidPropsComponent): number | undefined {
    return component.field?.id;
  }

  /**
   * Puts a prop of a field at `position` / `rotation` (world units), at rest, `scale` times its
   * kind's size, into the world if it was dormant.
   */
  placeProp(
    component: RigidPropsComponent,
    index: number,
    position: Vec3,
    rotation: [number, number, number, number],
    scale = 1,
  ): void {
    const prop = component.props[index];
    prop.scale = scale;
    prop.dormant = false;
    this.pending.commands.push({
      kind: 'place',
      field: this.register(component).id,
      index,
      position,
      rotation,
      scale,
    });
  }

  /** Takes a prop of a field out of the world: its body off, the prop dormant. */
  retireProp(component: RigidPropsComponent, index: number): void {
    component.props[index].dormant = true;
    this.pending.commands.push({ kind: 'retire', field: this.register(component).id, index });
  }

  /**
   * A prop of a field is drawn at another slot of its batch (RigidPropsComponent.slots): it is
   * drawn there from the next result on, moved or not.
   */
  reslot(component: RigidPropsComponent, index: number): void {
    this.register(component).moved.push(index);
  }

  // The simulation's fields go with it: the components forget them
  destroy(): void {
    for (const entity of this.world.getEntitiesWithComponents([RigidPropsComponent])) {
      entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName).field = undefined;
    }
    this.backend?.dispose();
    this.backend = undefined;
  }

  // Registers new fields with the simulation and passes on a heap's looseness; a field leaves it
  // when its component is detached (RegisteredField.release)
  private syncFields(): void {
    for (const entity of this.world.getEntitiesWithComponents([RigidPropsComponent])) {
      const component = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
      const field = this.register(component);
      const bulk = component.pile?.bulk;
      if (bulk !== undefined && bulk !== field.bulk) {
        field.bulk = bulk;
        this.pending.fields.push({ kind: 'bulk', id: field.id, bulk });
      }
    }
  }

  // A field as registered with the simulation, registered now when it is new
  private register(component: RigidPropsComponent): RegisteredField {
    if (component.field) return component.field;
    const count = component.props.length;
    const output = new SharedArrayBuffer(outputBytes(count));
    const unit = component.unit;
    const field: RegisteredField = {
      id: this.nextField++,
      output: fieldOutput(output, count),
      bulk: component.pile?.bulk,
      tinted: undefined,
      moved: [],
      release: () => {
        this.pending.fields.push({ kind: 'remove', id: field.id });
      },
    };
    this.pending.fields.push({
      kind: 'add',
      id: field.id,
      unit,
      kinds: component.kinds.map((kind) => ({
        halfExtents: kind.halfExtents,
        mass: kind.mass,
        air: kind.air,
        drawUnit: kind.material.materialType === 'procedural' ? 2 * kind.halfExtents[0] * unit : 1,
      })),
      props: component.props.map((prop) => ({
        kind: prop.kind,
        position: prop.position,
        rotation: prop.rotation,
        scale: prop.scale ?? 1,
        dormant: prop.dormant ?? false,
      })),
      pile: component.pile && { cellSize: component.pile.cellSize, bulk: component.pile.bulk },
      output,
    });
    component.field = field;
    return field;
  }

  // Sends what has gathered when the simulation is free
  private send(): void {
    const backend = this.backend;
    if (!backend || this.running) return;
    const input = this.pending;
    this.pending = emptyInput();
    input.flow = this.writeFlow();
    input.zones = this.zones(input.flow);
    input.simple =
      this.world
        .getEntitiesWithComponents([SimplePhysicsComponent])[0]
        ?.tryGetComponent(SimplePhysicsComponent)?.config ?? SIMPLE_PHYSICS;
    this.running = this.call(backend, input);
  }

  // The zones as they lie now, world units. A zone over the air's grid lies where the grid lies
  // now; a simulated zone needs the simulated air, and without it holds nowhere
  private zones(flow: FlowInput | undefined): ZoneInput[] {
    const zones: ZoneInput[] = [];
    for (const entity of this.world.getEntitiesWithComponents([PhysicsZoneComponent])) {
      const zone = entity.getComponent<PhysicsZoneComponent>(PhysicsZoneComponent.componentName);
      if (zone.level === 'simulated' && !flow) continue;
      let region: ZoneInput['region'];
      if (zone.region === 'airGrid') {
        if (!flow) continue;
        const side = flow.cellSize * flow.unit;
        const size: Physics.Vec3 = [flow.nx * side, flow.ny * side, flow.nz * side];
        region = {
          kind: 'box',
          center: [
            flow.origin[0] + size[0] / 2,
            flow.origin[1] + size[1] / 2,
            flow.origin[2] + size[2] / 2,
          ],
          size,
        };
      } else {
        region = zone.region;
      }
      zones.push({ level: zone.level, region, priority: zone.priority });
    }
    return zones;
  }

  // The air flow as it is now, written into its buffer: no call is out, so nothing reads it
  private writeFlow(): FlowInput | undefined {
    const field = this.airFlow;
    if (!field) {
      this.flowBuffer = undefined;
      return undefined;
    }
    const size = `${field.nx}x${field.ny}x${field.nz}`;
    if (this.flowBuffer?.size !== size) {
      const buffer = new SharedArrayBuffer(flowBytes(field));
      this.flowBuffer = { buffer, views: flowViews(buffer, field), size };
    }
    const { buffer, views } = this.flowBuffer;
    views.u.set(field.u);
    views.v.set(field.v);
    views.w.set(field.w);
    views.density.set(field.density);
    return {
      unit: field.unit,
      origin: [...field.origin],
      cellSize: field.cellSize,
      nx: field.nx,
      ny: field.ny,
      nz: field.nz,
      buffer,
      wind: [...field.wind],
      ambientDensity: field.ambientDensity,
    };
  }

  private async call(backend: PropBackend, input: PropInput): Promise<void> {
    try {
      this.result = await backend.run(input);
    } catch (error) {
      console.error('[PropWorldSystem] simulation failed', error);
    } finally {
      this.running = undefined;
    }
  }

  // Draws the props from the result that came in since the last frame: those the call wrote and
  // those drawn at another slot since, or every one while their states tint them or the tint goes
  private take(): void {
    const result = this.result;
    this.result = undefined;
    this.stepped = result?.stepped ?? 0;
    if (!result) return;
    this.callMs = result.callMs;
    const stats = new Map(result.stats.map((entry) => [entry.id, entry.stats]));
    for (const entity of this.world.getEntitiesWithComponents([
      RigidPropsComponent,
      InstanceRenderComponent,
    ])) {
      const component = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
      const field = component.field;
      const fieldStats = field && stats.get(field.id);
      if (!field || !fieldStats) continue;
      component.stats = fieldStats;
      const { rows, written, states } = field.output;
      const batches = entity.getComponent<InstanceRenderComponent>(
        InstanceRenderComponent.componentName,
      ).batches;
      const pile = component.pile;
      const highlight = pile?.highlight ?? false;
      const every = highlight || field.tinted !== highlight;
      field.tinted = highlight;
      const draw = (i: number) => {
        const prop = component.props[i];
        if (prop.dormant) return;
        const records = batches[prop.kind].records;
        if (records.kind !== 'upload') return;
        const at = component.slots[i] * MESH_INSTANCE_FLOATS;
        const data = records.data;
        const from = i * ROW_FLOATS;
        for (let k = 0; k < ROW_FLOATS; k++) data[at + MESH_INSTANCE.row0 + k] = rows[from + k];
        if (pile && every)
          data.set(highlight ? TINTS[states[i]] : UNTINTED, at + MESH_INSTANCE.params + 2);
      };
      if (every) {
        for (let i = 0; i < component.props.length; i++) draw(i);
      } else {
        for (let n = 1; n <= written[0]; n++) draw(written[n]);
        for (const i of field.moved) draw(i);
      }
      field.moved.length = 0;
    }
  }
}
