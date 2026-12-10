import type RAPIER from '@dimforge/rapier3d-simd-compat';
import { ColliderComponent } from '../../../components/physics/ColliderComponent';
import type { RigidPropsComponent } from '../../../components/physics/RigidPropsComponent';
import type { System } from '../../../core/ecs/System';
import { World } from '../../../core/ecs/World';
import { CollisionWorldSystem } from '../CollisionWorldSystem';
import { PropActionSystem } from '../PropActionSystem';
import { LocalPropBackend } from '../props/backend';
import type { PropField } from '../props/PropWorld';
import { PropWorldSystem } from '../props/PropWorldSystem';

/** A world with a floor, the collision world and the prop simulation on this thread. */
export interface PropTestWorld {
  world: World;
  collision: CollisionWorldSystem;
  props: PropWorldSystem;
  /** A field as the simulation holds it (its bodies, its pile); it must have been sent. */
  field(component: RigidPropsComponent): PropField;
  bodies(component: RigidPropsComponent): RAPIER.RigidBody[];
  run(seconds: number, step?: number): Promise<void>;
}

export async function propTestWorld(before: System[] = []): Promise<PropTestWorld> {
  (World as unknown as { instance: World | null }).instance = null;
  const world = new World();
  const collision = new CollisionWorldSystem();
  const backend = new LocalPropBackend();
  const props = new PropWorldSystem(() => backend);
  world.addSystem(collision);
  for (const system of before) world.addSystem(system);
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
  const field = (component: RigidPropsComponent) => {
    const id = props.fieldId(component);
    const found = id === undefined ? undefined : backend.simulation.world.fields.get(id);
    if (!found) throw new Error('field not in the simulation yet');
    return found;
  };
  return {
    world,
    collision,
    props,
    field,
    bodies: (component) => field(component).bodies,
    run: async (seconds, step = 1 / 60) => {
      for (let t = 0; t < seconds; t += step) await world.updateRender(step);
    },
  };
}
