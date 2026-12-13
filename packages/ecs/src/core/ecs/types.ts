import { IPoolable, IPoolableConfig } from '../pool/IPoolable';
import { ComponentData } from './Component';
import type { SystemBundle } from './SystemBundle';
import { World } from './World';

// define component constructor type
export type ComponentConstructor<T extends IComponent> = {
  new (...args: any[]): T;
  poolConfig: IPoolableConfig;
};

// A component class, as an entity's typed component lookups take it
export type ComponentType<T extends IComponent> = {
  new (...args: any[]): T;
  componentName: string;
};

// define component props type extraction
export type ComponentProps<T> = T extends new (props: infer P) => any ? P : never;

export type ComponentFactory<T extends IComponent> = (props?: ComponentProps<T>) => T;

/**
 * Entity interface
 */
export interface IEntity extends IPoolable {
  id: string;
  numericId: number;
  active: boolean;
  type: EntityType;
  toRemove: boolean;
  components: Map<string, IComponent>;

  addComponent(component: IComponent): void;
  removeComponent(componentName: string): void;
  getComponent<T extends IComponent<any>>(componentName: string): T;
  tryGetComponent<T extends IComponent>(type: ComponentType<T>): T | undefined;
  hasComponent(componentName: string): boolean;
  isType(type: EntityType): boolean;

  markForRemoval(): void;

  onRemoved(cb: (id: string) => void): void;
  notifyRemoved(): void;

  reset(): void;
  recreate(props: any): void;
}

/**
 * Component interface
 */
export interface IComponent<T = ComponentData> extends IPoolable {
  readonly name: string;
  entity: IEntity | null;
  enabled: boolean;

  onAttach(entity: IEntity): void;
  onDetach(): void;
  update(deltaTime: number): void;

  reset(): void;
  recreate(props: any): void;

  getData(): T;
  setData(data: T): void;
  updateData<K extends keyof T & string>(key: K, value: T[K]): void;
  getDataProperty<K extends keyof T & string>(key: K): T[K];
}

/**
 * A component that ties its entity's life to another entity's: removing the owner removes
 * every entity holding a link to it (World.removeEntity), and so on down the chain.
 */
export interface EntityOwnerLink {
  readonly ownerEntityId: string;
}

export function isEntityOwnerLink(
  component: IComponent,
): component is IComponent & EntityOwnerLink {
  return typeof (component as Partial<EntityOwnerLink>).ownerEntityId === 'string';
}

/**
 * System interface
 */

export type SystemType = 'logic' | 'render' | 'both';

/**
 * Which clock a system runs on. A `simulation` system advances the world: it does not run
 * while the world's time is stopped (World.setTimeStopped). A `presentation` system shows the
 * world and takes the viewer's input — input, camera, render — and runs on every frame.
 */
export type SystemClock = 'simulation' | 'presentation';

export interface ISystem {
  readonly name: string;
  readonly priority: number;
  readonly systemType: SystemType;
  readonly clock: SystemClock;
  enabled: boolean;

  init(): void | Promise<void>;
  destroy(): void;
  /**
   * Called after an update of the system threw: drop whatever state the update may have left
   * half done, so that the next one starts clean. A system that throws again on the update
   * after is suspended.
   */
  recover(error: unknown): void;

  setWorld(world: World): void;
  getWorld(): World;

  update(deltaTime: number, systemType: SystemType): void;

  canInvoke(): boolean;
  shouldUpdate(): boolean;
  setInvokeTimeGap(gap: number): void;
  setUpdateFrequency(frequency: number): void;
  setSkippable(skippable: boolean): void;
}

/**
 * World interface
 */
export interface IWorld {
  entities: Set<IEntity>;
  systems: Map<string, ISystem>;

  onEntityAdded: {
    subscribe: (handler: (entity: IEntity) => void) => void;
    unsubscribe: (handler: (entity: IEntity) => void) => void;
  };
  onEntityRemoved: {
    subscribe: (handler: (entity: IEntity) => void) => void;
    unsubscribe: (handler: (entity: IEntity) => void) => void;
  };

  addEntity(entity: IEntity): void;
  removeEntity(entity: IEntity): void;
  getEntityById(id: string): IEntity | undefined;
  getEntityByNumericId(numericId: number): IEntity | undefined;
  createEntity(type: EntityType): IEntity;
  createComponent<T extends IComponent, C extends ComponentConstructor<T>>(
    ComponentClass: C,
    props: ComponentProps<C>,
  ): T;
  poolComponents(componentClasses: readonly ComponentConstructor<IComponent>[]): void;
  addSystem(system: ISystem): void;
  addSystems(bundle: SystemBundle): Promise<void>;
  removeSystem(systemName: string): void;
  hasSystems(name: string): boolean;
  removeSystems(name: string): void;

  updateLogic(deltaTime: number): void;
  updateRender(deltaTime: number): void;
  update(deltaTime: number): void;
}

export type EntityType =
  | 'object'
  | 'player'
  | 'enemy'
  | 'projectile'
  | 'weapon'
  | 'effect'
  | 'areaEffect'
  | 'damageText'
  | 'pickup'
  | 'wall'
  | 'obstacle'
  | 'spawner'
  | 'boss'
  | 'minion'
  | 'trap'
  | 'portal'
  | 'npc'
  | 'trigger'
  | 'decoration'
  | 'particle'
  | 'ui'
  | 'camera'
  | 'light'
  | 'sound'
  | 'music'
  //
  | 'other';
