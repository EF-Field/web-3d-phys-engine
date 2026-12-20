import type RAPIER from '@dimforge/rapier3d-simd/rapier.js';
import { ColliderComponent } from '../../../components/physics/ColliderComponent';
import type { RigidPropsComponent } from '../../../components/physics/RigidPropsComponent';
import { WorldActionsComponent } from '../../../components/physics/WorldActionsComponent';
import type { System } from '../../../core/ecs/System';
import { World } from '../../../core/ecs/World';
import { CastEffectSystem } from '../../combat/CastEffectSystem';
import { MotionEffectSystem } from '../../combat/MotionEffectSystem';
import { BurstSystem } from '../BurstSystem';
import { CollisionWorldSystem } from '../CollisionWorldSystem';
import { VortexSystem } from '../VortexSystem';
import { WaveSystem } from '../WaveSystem';
import { PropActionSystem } from '../PropActionSystem';
import { LocalPropBackend } from '../props/backend';
import type { PropField } from '../props/simulation/PropWorld';
import { PropWorldSystem } from '../props/main/PropWorldSystem';

/**
 * A world with a floor, the collision world, what the casts do to the world (`actions`, `unit`
 * world units a metre) and the prop simulation on this thread.
 */
export interface PropTestWorld {
  world: World;
  actions: WorldActionsComponent;
  collision: CollisionWorldSystem;
  props: PropWorldSystem;
  /** A field as the simulation holds it (its bodies, its modules); it must have been sent. */
  field(component: RigidPropsComponent): PropField;
  /** A field's bodies by prop: none for a prop out of the world on its own (dormant, piled, flying, clustered). */
  bodies(component: RigidPropsComponent): (RAPIER.RigidBody | undefined)[];
  /** A field's bodies by prop, every one of which must have one. */
  present(component: RigidPropsComponent): RAPIER.RigidBody[];
  run(seconds: number, step?: number): Promise<void>;
}

export async function propTestWorld(before: System[] = [], unit = 1): Promise<PropTestWorld> {
  (World as unknown as { instance: World | null }).instance = null;
  const world = new World();
  const collision = new CollisionWorldSystem();
  const backend = new LocalPropBackend();
  const props = new PropWorldSystem(() => backend);
  // A tick a frame of the tests' 1/60 s frames
  props.rate = 60;
  world.addSystem(collision);
  for (const system of before) world.addSystem(system);
  world.addSystem(new CastEffectSystem());
  world.addSystem(new WaveSystem());
  world.addSystem(new VortexSystem());
  world.addSystem(new MotionEffectSystem());
  world.addSystem(new BurstSystem());
  world.addSystem(new PropActionSystem());
  world.addSystem(props);
  await world.initSystems();
  const floor = world.createEntity('object');
  floor.addComponent(
    world.createComponent(ColliderComponent, {
      shape3D: { kind: 'box', center: [0, -0.5, 0], halfExtents: [50, 0.5, 50] },
    }),
  );
  world.addEntity(floor);
  const actions = new WorldActionsComponent();
  actions.unit = unit;
  const scene = world.createEntity('object');
  scene.addComponent(actions);
  world.addEntity(scene);
  const field = (component: RigidPropsComponent) => {
    const id = props.fieldId(component);
    const found = id === undefined ? undefined : backend.simulation.world.fields.get(id);
    if (!found) throw new Error('field not in the simulation yet');
    return found;
  };
  return {
    world,
    actions,
    collision,
    props,
    field,
    bodies: (component) => field(component).bodies,
    present: (component) =>
      field(component).bodies.map((body, index) => {
        if (!body) throw new Error(`prop ${index} has no body`);
        return body;
      }),
    run: async (seconds, step = 1 / 60) => {
      for (let t = 0; t < seconds; t += step) await world.updateRender(step);
    },
  };
}
