import { encodeInstanceEmission, MESH_INSTANCE, MESH_INSTANCE_FLOATS } from '@renderer/frame/types';
import {
  AirFlowComponent,
  type AirFlowField,
} from '../../../../components/physics/AirFlowComponent';
import {
  SIMPLE_PHYSICS,
  SimplePhysicsComponent,
} from '../../../../components/physics/SimplePhysicsComponent';
import { RigidPropsComponent } from '../../../../components/physics/RigidPropsComponent';
import { ActiveCameraTag } from '../../../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../../../components/rendering/camera/Camera3DComponent';
import { InstanceRenderComponent } from '../../../../components/rendering/InstanceRenderComponent';
import { SystemPriorities } from '../../../../constants/systemPriorities';
import { System } from '../../../../core/ecs/System';
import type { Vec3 } from '../../../../types/types';
import { CollisionWorldSystem } from '../../CollisionWorldSystem';
import { placedZones } from '../../physicsZones';
import { SpatialGridComponent } from '../../../../components/physics/SpatialGridComponent';
import { PropActionSystem } from '../../PropActionSystem';
import { PropAnomalyLog } from '../simulation/anomalies';
import type { PropBackend } from '../backend';
import { type RegisteredField, registeredField } from './registeredField';
import {
  emptyInput,
  fieldOutput,
  type FlowInput,
  flowBytes,
  type FlowViews,
  flowViews,
  MAX_STEPS,
  outputBytes,
  POSE_FLOATS,
  type PropInput,
  type PropOutput,
  type PropPhases,
  type PropRate,
  PropState,
  STEP,
} from '../protocol';
import { blendPose, copyPose, stretchRows, writeRows } from './rows';
import { inView, VIEW_BESIDE, viewPlanes } from '../view';

// A field's highlight (RigidPropsComponent.highlight): a prop's tint by its state
const TINTS: Record<number, [number, number]> = {
  [PropState.DORMANT]: encodeInstanceEmission(0, 0, 0),
  [PropState.MOVING]: encodeInstanceEmission(2.5, 0.25, 0.25),
  [PropState.ASLEEP]: encodeInstanceEmission(2.5, 2.2, 0.2),
  [PropState.PILED]: encodeInstanceEmission(0.2, 0.6, 2.5),
  [PropState.FLYING]: encodeInstanceEmission(1.6, 0.3, 2.5),
  [PropState.CLUSTERED]: encodeInstanceEmission(0.3, 2.4, 0.5),
};
const UNTINTED = encodeInstanceEmission(0, 0, 0);
// A result that wrote more than one prop in this many has its poses taken as whole arrays: a
// prop's pose copied by itself costs what tens of them cost copied in one block
const WHOLE = 16;
const PROPS_CHANNEL = 'props';

/**
 * The main thread's side of the loose props' simulation, which runs elsewhere (PropBackend: a
 * worker). Each frame it gathers what changed — the static colliders and character bodies
 * (CollisionWorldSystem), the prop fields, props placed and retired, and what acts on them
 * (PropActionSystem) — into the next input, with the scene's simulated air and where each level
 * of physics holds (PhysicsZoneComponent) as they are when it goes; it never waits for the
 * simulation. The props are stepped at a fixed rate of simulated time (`rate`): a call goes out
 * once the simulation is free and a tick of the world's time has come due, and steps the ticks
 * due, so slowing or stopping the world's time slows or stops the work. The ticks a call cannot
 * step are dropped: a simulation that falls behind slows the props down, it never owes more.
 * The props are drawn blended from the poses before the latest result to those it wrote, over the
 * simulated time it stepped, so they move at the frame rate a tick behind; those out of the
 * camera's view are drawn where a result wrote them, once. The simulation writes
 * the output only during a call, and the result is taken before the next call is sent.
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
  private releaseChannel: (() => void) | undefined;
  /**
   * Simulated seconds the props moved on by in the result taken this frame: a long call is
   * stepped only so far, so whatever feeds props in at a rate goes by it.
   */
  stepped = 0;
  /** Ticks a simulated second the props are stepped at. */
  rate: PropRate = 30;
  // Milliseconds the simulation's last call took, all of it: what acts on the props and the steps
  callMs = 0;
  /**
   * Wall milliseconds the last result's ticks take to come due at the time scale they were sent
   * at: a call longer than that leaves the simulation behind, and the time it cannot step is
   * dropped.
   */
  budgetMs = 0;
  /** Simulated seconds dropped when the last call was sent, the simulation being behind. */
  dropped = 0;
  // Simulated seconds come due and not yet sent
  private owed = 0;
  private sentScale = 1;
  // Simulated seconds since the latest result was taken, and the seconds it stepped: how far
  // its props are blended
  private since = 0;
  private span = 0;
  // Of it, by part: the fields' modules, the forces on the bodies, the world's steps
  phases: PropPhases = { modules: 0, bodies: 0, world: 0, stages: {} };
  // What the simulation's self-checks found, reported on the console
  readonly anomalies = new PropAnomalyLog();

  /** `checks`: whether each call runs the simulation's self-checks and reports what they find. */
  constructor(
    private readonly make: () => PropBackend,
    private readonly checks = false,
  ) {
    super(PropWorldSystem.systemName, SystemPriorities.PROP_WORLD, 'render');
  }

  async init(): Promise<void> {
    const backend = this.make();
    await backend.init();
    this.backend = backend;
    this.releaseChannel = this.world.replay.defineChannel(
      PROPS_CHANNEL,
      () => this.running ?? Promise.resolve(),
    );
  }

  /** The backend the simulation runs on; undefined until init. */
  get simulation(): PropBackend | undefined {
    return this.backend;
  }

  update(deltaTime: number): void {
    // The result is taken in the step it was taken in when recorded (replay: the props channel)
    const arrived = this.world.replay.arrived(PROPS_CHANNEL, this.result !== undefined);
    const fresh = arrived && this.take();
    if (!arrived) this.stepped = 0;
    this.draw(deltaTime, fresh);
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
    this.owed += deltaTime;
    this.syncFields();
    if (collision) {
      input.statics.push(...collision.staticChanges());
      input.pushers = collision.pushers();
    }
    if (actions) {
      input.wakes = actions.sources;
      input.blasts = [...actions.blasts];
      input.kicks.push(...actions.kicks);
      input.sweeps.push(...actions.sweeps);
      input.vortices = [...actions.vortices];
      input.holds = [...actions.holds];
      input.airWaves = [...actions.airWaves];
      input.winds = [...actions.winds];
      input.strikes = [...actions.strikes];
    }
    this.send();
  }

  /** A field's id in the simulation; undefined until it is registered. */
  fieldId(component: RigidPropsComponent): number | undefined {
    return component.field?.id;
  }

  /**
   * Puts a prop of a field at `position` / `rotation` (world units), at `velocity` (world units
   * a second; at rest without one), `scale` times its kind's size, into the world if it was
   * dormant. It weighs `mass` kilograms at its kind's size, and keeps to it until placed again.
   */
  placeProp(
    component: RigidPropsComponent,
    index: number,
    position: Vec3,
    rotation: [number, number, number, number],
    scale = 1,
    velocity?: Vec3,
    mass = component.kinds[component.props[index].kind].mass,
  ): void {
    const prop = component.props[index];
    prop.scale = scale;
    prop.mass = mass;
    prop.dormant = false;
    const field = this.register(component);
    field.placing.push(index);
    this.pending.commands.push({
      kind: 'place',
      field: field.id,
      index,
      position,
      rotation,
      scale,
      mass,
      velocity,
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
    this.releaseChannel?.();
    this.releaseChannel = undefined;
    this.backend?.dispose();
    this.backend = undefined;
  }

  // Registers new fields with the simulation and passes on a heap's looseness; a field leaves it
  // when its component is detached (RegisteredField.release)
  private syncFields(): void {
    for (const entity of this.world.getEntitiesWithComponents([RigidPropsComponent])) {
      const component = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
      const field = this.register(component);
      const bulk = component.modules?.heap?.bulk;
      if (bulk !== undefined && bulk !== field.bulk) {
        field.bulk = bulk;
        this.pending.fields.push({ kind: 'bulk', id: field.id, bulk });
      }
    }
  }

  // A field as registered with the simulation, registered now when it is new
  private register(component: RigidPropsComponent): RegisteredField {
    if (component.field) return component.field;
    const { count } = component;
    const output = new SharedArrayBuffer(outputBytes(count));
    const unit = component.unit;
    const id = this.nextField++;
    const field = registeredField(
      id,
      fieldOutput(output, count),
      startPoses(component),
      unit,
      component.modules?.heap?.bulk,
      () => {
        this.pending.fields.push({ kind: 'remove', id });
      },
      this.world
        .getEntitiesWithComponents([SpatialGridComponent])[0]
        ?.getComponent<SpatialGridComponent>(SpatialGridComponent.componentName).index,
    );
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
      table: component.table,
      spentStrike: component.spentStrike,
      modules: component.modules,
      output,
    });
    component.field = field;
    return field;
  }

  // Sends what has gathered, with the ticks come due, when the simulation is free and its last
  // result taken
  private send(): void {
    const backend = this.backend;
    if (!backend || this.running || this.result) return;
    const tick = 1 / this.rate;
    const due = Math.floor(this.owed / tick + 1e-6);
    if (due === 0) return;
    const ticks = Math.min(due, Math.floor((MAX_STEPS * STEP) / tick + 1e-6));
    this.owed = Math.max(0, this.owed - ticks * tick);
    this.dropped = 0;
    if (this.owed >= tick) {
      this.dropped = this.owed - (this.owed % tick);
      this.owed %= tick;
    }
    this.sentScale = this.world.getTimeScale();
    const input = this.pending;
    this.pending = emptyInput();
    input.dt = ticks * tick;
    input.checks = this.checks;
    for (const entity of this.world.getEntitiesWithComponents([RigidPropsComponent])) {
      const field = entity.getComponent<RigidPropsComponent>(
        RigidPropsComponent.componentName,
      ).field;
      if (!field) continue;
      field.placed = field.placing;
      field.placing = [];
    }
    input.flow = this.writeFlow();
    input.zones = placedZones(this.world, input.flow);
    input.view = this.view();
    input.simple =
      this.world
        .getEntitiesWithComponents([SimplePhysicsComponent])[0]
        ?.tryGetComponent(SimplePhysicsComponent)?.config ?? SIMPLE_PHYSICS;
    this.running = this.call(backend, input);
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

  // The planes about what the camera sees now, none without a camera
  private view(): Float32Array | undefined {
    const camera = this.world
      .getEntitiesWithComponents([Camera3DComponent, ActiveCameraTag])[0]
      ?.tryGetComponent(Camera3DComponent);
    return camera && viewPlanes(camera.viewProjectionMatrix);
  }

  // Takes the result that came in since the last frame: each prop it wrote is blended from where
  // it is drawn now to where it was written, but one placed by the call, drawn where it was put
  private take(): boolean {
    const result = this.result;
    this.result = undefined;
    this.stepped = result?.stepped ?? 0;
    if (!result) return false;
    this.callMs = result.callMs;
    this.phases = result.phases;
    this.budgetMs = (result.stepped * 1000) / this.sentScale;
    this.since = 0;
    this.span = result.stepped;
    this.anomalies.take(result.anomalies);
    const stats = new Map(result.stats.map((entry) => [entry.id, entry.stats]));
    const view = this.view();
    for (const entity of this.world.getEntitiesWithComponents([RigidPropsComponent])) {
      const component = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
      const field = component.field;
      const fieldStats = field && stats.get(field.id);
      if (!field || !fieldStats) continue;
      component.stats = fieldStats;
      const { poses, written } = field.output;
      const { shown, from, to, blending, inBlend } = field;
      // A result that wrote a good part of the field: the arrays are copied whole, which gives
      // every prop what the props it wrote and those being blended are to get (a prop it did not
      // write has in `poses` what `to` has of it, and is blended from nowhere)
      const whole = written[0] * WHOLE > inBlend.length;
      if (whole) {
        from.set(shown);
        to.set(poses);
      } else {
        for (const i of blending) {
          const at = i * POSE_FLOATS;
          copyPose(from, shown, at);
        }
      }
      const beside = VIEW_BESIDE * component.unit;
      let left = false;
      for (let n = 1; n <= written[0]; n++) {
        const i = written[n];
        const at = i * POSE_FLOATS;
        if (!whole) copyPose(to, poses, at);
        field.places.moved(i);
        // One nobody can see before the next result is drawn where it is, once, not blended there
        if (view && !inView(view, to[at], to[at + 1], to[at + 2], beside)) {
          copyPose(shown, to, at);
          field.moved.push(i);
          if (inBlend[i]) {
            inBlend[i] = 0;
            left = true;
          }
          continue;
        }
        if (inBlend[i]) continue;
        if (!whole) copyPose(from, shown, at);
        inBlend[i] = 1;
        blending.push(i);
      }
      if (left) {
        let kept = 0;
        for (const i of blending) if (inBlend[i]) blending[kept++] = i;
        blending.length = kept;
      }
      for (const i of field.placed) {
        const at = i * POSE_FLOATS;
        copyPose(from, to, at);
      }
      field.placed = [];
    }
    return true;
  }

  // Draws the props being blended where they are `deltaTime` simulated seconds on, and those to
  // draw once (RegisteredField.moved); while their states tint them, those the result changed the
  // states of too, and every one when the tint comes or goes
  private draw(deltaTime: number, fresh: boolean): void {
    this.since += deltaTime;
    const t = this.span > 0 ? Math.min(1, this.since / this.span) : 1;
    for (const entity of this.world.getEntitiesWithComponents([
      RigidPropsComponent,
      InstanceRenderComponent,
    ])) {
      const component = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
      const field = component.field;
      if (!field) continue;
      const { states, restated } = field.output;
      const { shown, from, to, blending, inBlend } = field;
      const batches = entity.getComponent<InstanceRenderComponent>(
        InstanceRenderComponent.componentName,
      ).batches;
      const { modules, highlight } = component;
      const halves = component.table?.halfExtents;
      const every = fresh && field.tinted !== highlight;
      if (fresh) field.tinted = highlight;
      const show = (i: number) => {
        const prop = component.props[i];
        if (prop?.dormant) return;
        const records = batches[prop?.kind ?? 0].records;
        if (records.kind !== 'upload') return;
        const at = component.slots[i] * MESH_INSTANCE_FLOATS;
        const data = records.data;
        const pose = i * POSE_FLOATS;
        writeRows(data, at + MESH_INSTANCE.row0, shown, pose, shown[pose + 7]);
        if (halves) stretchRows(data, at + MESH_INSTANCE.row0, halves, 3 * i);
        if (modules && (every || highlight))
          data.set(highlight ? TINTS[states[i]] : UNTINTED, at + MESH_INSTANCE.params + 2);
      };
      for (const i of blending) blendPose(shown, from, to, i * POSE_FLOATS, t);
      if (every) {
        for (let i = 0; i < component.count; i++) show(i);
      } else {
        for (const i of blending) show(i);
        for (const i of field.moved) show(i);
        if (fresh && highlight) for (let n = 1; n <= restated[0]; n++) show(restated[n]);
      }
      field.moved.length = 0;
      if (t >= 1) {
        for (const i of blending) inBlend[i] = 0;
        blending.length = 0;
      }
    }
  }
}

// The poses the field's props enter the world at; a dormant one draws nothing
function startPoses(component: RigidPropsComponent): Float32Array {
  const poses = new Float32Array(component.count * POSE_FLOATS);
  if (component.table) {
    const { count, positions, rotations } = component.table;
    for (let i = 0; i < count; i++) {
      const at = i * POSE_FLOATS;
      for (let k = 0; k < 3; k++) poses[at + k] = positions[3 * i + k];
      for (let k = 0; k < 4; k++) poses[at + 3 + k] = rotations[4 * i + k];
      poses[at + 7] = 1;
    }
    return poses;
  }
  component.props.forEach((prop, i) => {
    if (prop.dormant) return;
    const at = i * POSE_FLOATS;
    poses.set(prop.position, at);
    poses.set(prop.rotation, at + 3);
    poses[at + 7] = component.drawScale(i);
  });
  return poses;
}
