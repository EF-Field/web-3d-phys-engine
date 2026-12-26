import { generateEntityId } from '../../utils/name';
import { ComponentPoolList, EntityPoolList } from '../pool/constants';
import { PoolManager } from '../pool/PoolManager';
import { Entity } from './Entity';
import { EventEmitter } from './EventEmitter';
import { worldDigest } from '../replay/digest';
import { ReplaySession } from '../replay/ReplaySession';
import { System } from './System';
import { isSystemBundle, type SystemBundle } from './SystemBundle';
import {
  ComponentConstructor,
  ComponentProps,
  ComponentType,
  EntityType,
  IComponent,
  ISystem,
  IWorld,
  isEntityOwnerLink,
} from './types';

interface AddedBundle {
  bundle: SystemBundle;
  // Settles once every system of the bundle runs
  ready: Promise<void>;
  removed: boolean;
}

interface QueryNode {
  children: Map<string, QueryNode>;
  entities?: readonly Entity[];
  version?: number;
}

/**
 * World class that manages all entities and systems
 */
export class World implements IWorld {
  static instance: World;

  entities: Set<Entity> = new Set();
  private entitiesByType: Map<EntityType, Entity[]> = new Map();
  private entitiesById: Map<string, Entity> = new Map();

  systems: Map<string, ISystem> = new Map();
  renderSystems: ISystem[] = [];
  logicSystems: ISystem[] = [];
  private readonly bundles = new Map<string, AddedBundle>();
  // Systems whose last update threw, and those not run any more for throwing twice in a row
  private readonly faulted = new Set<ISystem>();
  private readonly suspended = new Set<ISystem>();
  // Whether initSystems has run: a system added from then on is initialized before it runs
  private systemsInitialized = false;

  private eventEmitter: EventEmitter = new EventEmitter();

  // Query results by component-name path, valid while their version is the structure's:
  // a frame that adds or removes no entity and no component queries without allocating
  private structureVersion = 0;
  private readonly queries: QueryNode = { children: new Map() };
  private readonly structureChanged = (): void => {
    this.structureVersion++;
  };

  private timeStopped = false;
  private timeScale = 1;
  /** The world's random numbers, and the record / play of a repeatable run (ReplaySession) */
  readonly replay = new ReplaySession();
  private elapsedSimulationTime = 0;

  private poolManager: PoolManager = PoolManager.getInstance();

  constructor() {
    if (World.instance) {
      console.warn('World already exists');
      return;
    }
    World.instance = this;
    // Initialize entity pools for different types
    this.initializeEntityPools();
    // Initialize component pools
    this.initializeComponentPools();
  }

  private initializeEntityPools(): void {
    // Create pools for different entity types
    const entityTypes: EntityType[] = EntityPoolList;

    entityTypes.forEach((type) => {
      this.poolManager.createEntityPool(
        type,
        () => new Entity(generateEntityId(type), type),
        Entity.poolConfig.initialSize,
        Entity.poolConfig.maxSize,
      );
    });
  }

  private initializeComponentPools(): void {
    // Create pools for all component classes
    this.poolComponents(ComponentPoolList);
  }

  /**
   * Gives each of the component classes a pool, where it has none: how a package other than
   * this one has its components pooled (ComponentPoolList lists this package's own). A system
   * bundle names its package's (`SystemBundle.components`).
   */
  poolComponents(componentClasses: readonly ComponentConstructor<IComponent>[]): void {
    componentClasses.forEach((ComponentClass) => {
      if (this.poolManager.poolsComponent(ComponentClass)) return;
      this.poolManager.createComponentPool(
        ComponentClass,
        (props: Any) => new ComponentClass(props),
        ComponentClass.poolConfig.initialSize,
        ComponentClass.poolConfig.maxSize,
      );
    });
  }

  /**
   * A number that changes whenever an entity or a component is added or removed, and only then:
   * what is built from the entities that have some components holds while it stays.
   */
  get structure(): number {
    return this.structureVersion;
  }

  // Event emitter getters
  get onEntityAdded() {
    return {
      subscribe: (handler: (entity: Entity) => void) =>
        this.eventEmitter.on('entityAdded', handler),
      unsubscribe: (handler: (entity: Entity) => void) =>
        this.eventEmitter.off('entityAdded', handler),
    };
  }

  get onEntityRemoved() {
    return {
      subscribe: (handler: (entity: Entity) => void) =>
        this.eventEmitter.on('entityRemoved', handler),
      unsubscribe: (handler: (entity: Entity) => void) =>
        this.eventEmitter.off('entityRemoved', handler),
    };
  }

  addEntity(entity: Entity): void {
    this.entities.add(entity);
    entity.onStructureChanged = this.structureChanged;
    this.structureVersion++;
    this.entitiesById.set(entity.id, entity);
    this.eventEmitter.emit('entityAdded', entity);

    this.entitiesByType.set(entity.type, [...(this.entitiesByType.get(entity.type) ?? []), entity]);
  }

  /**
   * Removes `entity`, then every entity tied to it by an EntityOwnerLink (an effect drawn with
   * it, a weapon carried on it), down the chain. Removing an entity already gone does nothing,
   * so an owner and its dependents may be removed in any order.
   */
  removeEntity(entity: Entity): void {
    if (!this.entities.has(entity)) return;
    const id = entity.id;
    this.detachEntity(entity);
    for (const dependent of this.dependentsOf(id)) this.removeEntity(dependent);
  }

  private dependentsOf(ownerId: string): Entity[] {
    const dependents: Entity[] = [];
    for (const candidate of this.entities) {
      for (const component of candidate.components.values()) {
        if (isEntityOwnerLink(component) && component.ownerEntityId === ownerId) {
          dependents.push(candidate);
          break;
        }
      }
    }
    return dependents;
  }

  private detachEntity(entity: Entity): void {
    // Notify all subscribers that the entity is being removed
    entity.notifyRemoved();

    // Clean up components when the entity is actually removed
    entity.components.forEach((component) => {
      // Detach component from entity first
      component.onDetach();
      // Return component to pool (component will be reset when retrieved)
      this.poolManager.returnComponentToPool(
        component.constructor as ComponentConstructor<IComponent>,
        component,
      );
    });

    // Clear entity's component map before reset
    entity.components.clear();

    // Reset entity (this will clear callbacks and set default state)
    entity.reset();

    this.entities.delete(entity);
    entity.onStructureChanged = undefined;
    this.structureVersion++;
    this.entitiesById.delete(entity.id);
    this.eventEmitter.emit('entityRemoved', entity);
    // Return entity to pool
    this.poolManager.returnEntityToPool(entity.type, entity);

    this.entitiesByType.set(
      entity.type,
      this.entitiesByType.get(entity.type)?.filter((e) => e !== entity) ?? [],
    );
  }

  createEntity(type: EntityType): Entity {
    const entity = this.poolManager.getEntityFromPool(type);
    if (entity) {
      // Recreate the entity with new properties when retrieved from pool
      entity.recreate({ type });
      return entity;
    }
    // Fallback to creating new entity if pool is empty
    return new Entity(generateEntityId(type), type);
  }

  createComponent<T extends IComponent, C extends ComponentConstructor<T>>(
    ComponentClass: C,
    props: ComponentProps<C>,
  ): T {
    const component = this.poolManager.getComponentFromPool(ComponentClass, props);
    if (component) {
      return component as T;
    }
    return new ComponentClass(props);
  }

  getEntityById(id: string): Entity | undefined {
    return this.entitiesById.get(id);
  }

  getEntityByNumericId(numericId: number): Entity | undefined {
    for (const entity of this.entities) {
      if (entity.numericId === numericId) {
        return entity;
      }
    }
    return undefined;
  }

  addSystem(system: ISystem): void {
    system.setWorld(this);
    if (this.systems.has(system.name)) {
      console.warn(`System ${system.name} already exists.`);
      return;
    }
    this.systems.set(system.name, system);
    if (system.systemType === 'logic' || system.systemType === 'both') {
      this.logicSystems.push(system);
    }
    if (system.systemType === 'render' || system.systemType === 'both') {
      this.renderSystems.push(system);
    }
    this.updateSystemOrder();
  }

  /**
   * Adds every system of the bundle and of the bundles it holds, after laying what the bundle
   * lays in the world (SystemBundle.attach). A bundle already added is skipped as a whole, so a
   * feature may add the bundle it needs without asking first. Added before the world's systems
   * are initialized, its systems are initialized with them (initSystems); added after, each is
   * initialized first, in the order of its priority, and runs only once all are: the promise
   * settles then.
   */
  addSystems(bundle: SystemBundle): Promise<void> {
    const added = this.bundles.get(bundle.name);
    if (added) return added.ready;
    const entry: AddedBundle = { bundle, ready: Promise.resolve(), removed: false };
    this.bundles.set(bundle.name, entry);
    if (bundle.components) this.poolComponents(bundle.components);
    bundle.attach?.(this);
    const systems: ISystem[] = [];
    const nested: Promise<void>[] = [];
    for (const member of bundle.members) {
      if (isSystemBundle(member)) nested.push(this.addSystems(member));
      else systems.push(member);
    }
    if (!this.systemsInitialized) {
      for (const system of systems) this.addSystem(system);
      entry.ready = Promise.all(nested).then(() => undefined);
      return entry.ready;
    }
    entry.ready = (async () => {
      systems.sort((a, b) => a.priority - b.priority);
      for (const system of systems) {
        // A system's init looks the world up already
        system.setWorld(this);
        await system.init();
      }
      // Removed while its systems were initializing: they never ran, and go as they would have
      if (entry.removed) {
        for (const system of systems) system.destroy();
        return;
      }
      for (const system of systems) this.addSystem(system);
      await Promise.all(nested);
    })();
    return entry.ready;
  }

  /** Whether a bundle of this name is added. */
  hasSystems(name: string): boolean {
    return this.bundles.has(name);
  }

  /**
   * Removes every system of the bundle of this name and of the bundles it holds, then takes away
   * what the bundle laid in the world (SystemBundle.detach), then destroys each system
   * (System.destroy), so a bundle that is added only while its feature is on leaves nothing
   * running and nothing of what it made behind once it is off. A system the bundle names that
   * was added on its own (an earlier one of the same name) is not the bundle's and stays.
   */
  removeSystems(name: string): void {
    const entry = this.bundles.get(name);
    if (!entry) return;
    this.bundles.delete(name);
    entry.removed = true;
    const { bundle } = entry;
    // The bundles it holds go first, as they came in after it
    for (const member of bundle.members) {
      if (isSystemBundle(member)) this.removeSystems(member.name);
    }
    const removed: ISystem[] = [];
    for (const member of bundle.members) {
      if (isSystemBundle(member) || this.systems.get(member.name) !== member) continue;
      this.removeSystem(member.name);
      removed.push(member);
    }
    bundle.detach?.(this);
    for (const system of removed) system.destroy();
  }

  removeSystem(systemName: string): void {
    const system = this.systems.get(systemName);
    if (!system) return;
    this.systems.delete(systemName);
    this.logicSystems = this.logicSystems.filter((s) => s !== system);
    this.renderSystems = this.renderSystems.filter((s) => s !== system);
    this.faulted.delete(system);
    this.suspended.delete(system);
  }

  /**
   * Initialize systems in the order of their priority
   *
   * all systems should be sorted by priority and initialized in the order of their priority.
   * Async inits are awaited sequentially so a later system can rely on an earlier one being
   * fully initialized — "initialized" only becomes true when this promise resolves.
   */
  async initSystems(): Promise<void> {
    this.systemsInitialized = true;
    const systems = Array.from(this.systems.values());
    systems.sort((a, b) => a.priority - b.priority);
    for (const system of systems) {
      await system.init();
    }
  }

  private updateSystemOrder(): void {
    this.logicSystems = this.logicSystems.sort((a, b) => a.priority - b.priority);
    this.renderSystems = this.renderSystems.sort((a, b) => a.priority - b.priority);
  }

  updateSystemPriority(systemName: string, newPriority: number): void {
    const system = this.systems.get(systemName);
    if (!system) return;

    // Update the system's priority using Object.defineProperty
    Object.defineProperty(system, 'priority', {
      value: newPriority,
      writable: true,
    });

    // Reorder systems
    this.updateSystemOrder();
  }

  getSystem<T extends System>(systemName: string, requesterPriority: number): T | null {
    const system = this.systems.get(systemName);
    if (!system) return null;

    // Check if the requesting system has a lower priority (higher number)
    if (requesterPriority < system.priority) {
      console.warn(
        `System ${systemName} cannot be accessed by a system with priority ${requesterPriority} ` +
          `as it has priority ${system.priority}. Systems can only access systems with lower priority because the data may not be ready.`,
      );
      return system as T;
    }

    return system as T;
  }

  // todo: use lru cache
  /**
   * The entities carrying every one of `componentTypes`. The array is shared by every caller
   * of the same query until the world's structure changes, and is never mutated afterwards:
   * removing an entity while iterating it is safe, and it must not be modified.
   */
  getEntitiesWithComponents(
    componentTypes: readonly { componentName: string }[],
  ): readonly Entity[] {
    let node = this.queries;
    for (const { componentName } of componentTypes) {
      let child = node.children.get(componentName);
      if (!child) node.children.set(componentName, (child = { children: new Map() }));
      node = child;
    }
    if (node.entities === undefined || node.version !== this.structureVersion) {
      node.entities = Array.from(this.entities).filter((entity) =>
        componentTypes.every((ComponentType) => entity.hasComponent(ComponentType.componentName)),
      );
      node.version = this.structureVersion;
    }
    return node.entities;
  }

  /**
   * The component of a class the scene holds once (its actions, its air, its grids), on whichever
   * entity carries it; undefined when none does.
   */
  single<T extends IComponent>(type: ComponentType<T>): T | undefined {
    return this.getEntitiesWithComponents([type])[0]?.tryGetComponent(type);
  }

  getEntitiesByType(type: EntityType): Entity[] {
    if (this.entitiesByType.has(type)) {
      return this.entitiesByType.get(type)!;
    }
    const entities = Array.from(this.entities).filter((entity) => entity.isType(type));
    this.entitiesByType.set(type, entities);
    return entities;
  }

  getEntitiesByCondition(condition: (entity: Entity) => boolean): Entity[] {
    return Array.from(this.entities).filter(condition);
  }

  /**
   * Seconds the world has run, stopped time excluded and scaled by the time scale: the time its
   * simulation systems have advanced by, and the clock time-driven shading reads.
   */
  get simulationTime(): number {
    return this.elapsedSimulationTime;
  }

  isTimeStopped(): boolean {
    return this.timeStopped;
  }

  /**
   * Stops or resumes the world's time. While it is stopped no simulation system runs, so
   * every state they keep — poses, clip and effect clocks, particles, movement, the input
   * they read — holds where it was; presentation systems (input, camera, render) go on.
   */
  setTimeStopped(stopped: boolean): void {
    this.timeStopped = stopped;
  }

  getTimeScale(): number {
    return this.timeScale;
  }

  /**
   * How fast the world's time runs against the frame clock (1 = real time, 0.5 = half speed).
   * Every simulation system advances by the scaled step, so poses, root motion, movement,
   * skills and effects all keep in step with each other; presentation systems keep the
   * frame clock.
   */
  setTimeScale(scale: number): void {
    if (!Number.isFinite(scale) || scale <= 0) {
      throw new RangeError(`World time scale must be a positive number, got ${scale}`);
    }
    this.timeScale = scale;
  }

  /**
   * The simulation step that a frame of `frameDelta` seconds makes: 0 while time is stopped,
   * else scaled by the time scale. For presentation systems that show simulation state.
   */
  simulationStep(frameDelta: number): number {
    return this.timeStopped || this.replay.holding ? 0 : frameDelta * this.timeScale;
  }

  private runs(system: ISystem): boolean {
    return this.replay.holding || !this.timeStopped || system.clock === 'presentation';
  }

  private stepOf(system: ISystem, frameDelta: number): number {
    if (system.clock === 'presentation') return frameDelta;
    return this.replay.holding ? 0 : frameDelta * this.timeScale;
  }

  /**
   * One update of one system. A system that throws does not take the frame with it: the error
   * is reported under its name, the system is told to recover, and the systems after it run.
   * One that throws on its very next update as well is suspended (`resumeSystem` puts it back),
   * since whatever it trips over is still there.
   */
  private async run(system: ISystem, deltaTime: number, kind: 'logic' | 'render'): Promise<void> {
    if (this.suspended.has(system)) return;
    try {
      await system.update(this.stepOf(system, deltaTime), kind);
      this.faulted.delete(system);
    } catch (error) {
      const again = this.faulted.has(system);
      console.error(
        `[World] ${system.name} threw in its ${kind} update${again ? ' again: suspended' : ''}`,
        error,
      );
      if (again) {
        this.faulted.delete(system);
        this.suspended.add(system);
      } else {
        this.faulted.add(system);
        try {
          system.recover(error);
        } catch (failed) {
          console.error(`[World] ${system.name} could not recover: suspended`, failed);
          this.faulted.delete(system);
          this.suspended.add(system);
        }
      }
      this.emit('systemFault', system.name, this.suspended.has(system), error);
    }
  }

  /** The names of the systems suspended for throwing twice in a row. */
  get suspendedSystems(): string[] {
    return [...this.suspended].map((system) => system.name);
  }

  /** Lets a suspended system run again, recovered first. */
  resumeSystem(systemName: string): void {
    const system = this.systems.get(systemName);
    if (!system || !this.suspended.delete(system)) return;
    system.recover(undefined);
  }

  async updateLogic(deltaTime: number): Promise<void> {
    if (!this.replay.admits() || this.replay.holding) return;
    this.replay.beginStep('logic', deltaTime);
    for (const system of this.logicSystems) {
      if (!this.runs(system)) continue;
      // skip cooldown systems
      if (!system.canInvoke()) continue;

      // logic systems are always updated
      await this.run(system, deltaTime, 'logic');
    }
  }

  async updateRender(deltaTime: number): Promise<void> {
    if (!this.replay.admits()) return;
    this.replay.beginStep('render', deltaTime);
    this.elapsedSimulationTime += this.simulationStep(deltaTime);
    for (const system of this.renderSystems) {
      if (!this.runs(system)) continue;
      // skip cooldown systems
      if (!system.canInvoke()) continue;

      if (system.shouldUpdate()) {
        await this.run(system, deltaTime, 'render');
      }
    }
    if (this.replay.mode !== 'live') this.replay.endRenderStep(worldDigest(this.entities));
  }

  async update(deltaTime: number): Promise<void> {
    await this.updateLogic(deltaTime);
    await this.updateRender(deltaTime);
  }

  // Add direct event methods
  on(event: string, handler: (...args: Any[]) => void): void {
    this.eventEmitter.on(event, handler);
  }

  off(event: string, handler: (...args: Any[]) => void): void {
    this.eventEmitter.off(event, handler);
  }

  emit(event: string, ...args: Any): void {
    this.eventEmitter.emit(event, args);
  }

  /**
   * Destroy the world instance
   */
  destroy(): void {
    // Clear all entities
    this.entities.clear();

    // Clear all systems
    this.systems.clear();

    // Clear the singleton instance
    World.instance = null as Any;
  }
}
