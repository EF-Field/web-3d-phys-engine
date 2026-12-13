import { HeatFieldComponent } from '@ecs/components/physics/HeatFieldComponent';
import { RigidPropsComponent, type RigidProp } from '@ecs/components/physics/RigidPropsComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { InstanceRenderComponent } from '@ecs/components/rendering/InstanceRenderComponent';
import { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { createHeatFieldEntity } from '@ecs/entities/areaEffects/heatField';
import { createRigidProps } from '@ecs/entities/rigidProps';
import { fieldOutput, outputBytes, ROW_FLOATS } from '@ecs/systems/physics/props/protocol';
import { registeredField } from '@ecs/systems/physics/props/registeredField';
import { createAirGrid, settleAir } from '@reaction/air/air';
import { airVelocityAt } from '@reaction/air/momentum';
import { STANDARD_CONTENT } from '@reaction/content/standard';
import { createAir } from '@reaction/core/medium';
import { compileRules } from '@reaction/core/rules';
import { REACTION_COMPONENTS } from '@reaction/ecs/components';
import { FlameViewComponent } from '@reaction/ecs/FlameViewComponent';
import { FlameViewSystem } from '@reaction/ecs/FlameViewSystem';
import { HeatFieldSystem } from '@reaction/ecs/HeatFieldSystem';
import { ReactionMediumComponent } from '@reaction/ecs/ReactionMediumComponent';
import { ReactionSystem } from '@reaction/ecs/ReactionSystem';
import { ReactiveBodyComponent } from '@reaction/ecs/ReactiveBodyComponent';
import { ReactivePropsComponent } from '@reaction/ecs/ReactivePropsComponent';
import { ReactivePropsSystem } from '@reaction/ecs/ReactivePropsSystem';
import type { AirDraw, AirDrawn } from '@reaction/air/draws';
import { drawFromAir } from '@reaction/air/draws';
import { advanceAir } from '@reaction/air/step';
import type { AirTie } from '@reaction/air/ties';
import { PROP_ROW, type PropBodies } from '@reaction/world/props';
import { RemoteReactions } from '@reaction/world/remote';
import type { AirStepper } from '@reaction/world/types';
import { ReactionWorld } from '@reaction/world/world';
import { MESH_INSTANCE, MESH_INSTANCE_FLOATS } from '@renderer/frame/types';
import { describe, expect, it } from 'vitest';

type Named = { componentName: string };

// The reacting props of a field as carriers: the reactions are stepped here
function carriersOf(reactive: ReactivePropsComponent) {
  return (reactive.carriers as PropBodies).carriers;
}

// The part of a world the reaction systems use, over real entities
function fakeWorld() {
  const entities: Entity[] = [];
  let next = 0;
  const world = {
    entities,
    getEntitiesWithComponents: (types: Named[]) =>
      entities.filter((entity) => types.every((type) => entity.hasComponent(type.componentName))),
    createEntity: (type: string) => new Entity(`e${next++}`, type as never),
    createComponent: <P, C>(type: new (props: P) => C, props: P) => new type(props),
    addEntity: (entity: Entity) => entities.push(entity),
    removeEntity: (entity: Entity) => {
      const at = entities.indexOf(entity);
      if (at >= 0) entities.splice(at, 1);
    },
    // The prop simulation: retiring is all the reactions ask of it
    getSystem: () => ({
      reslot: () => {},
      retireProp: (field: RigidPropsComponent, index: number) => {
        field.props[index].dormant = true;
      },
    }),
  };
  return world as typeof world & World;
}

const UNIT = 10;
const material = { materialKey: 'leaf', materialType: 'procedural' } as never;

// Leaves lying flat on the ground, `spacing` metres apart about the origin: `side` of them
// along z and `length` along x
function scene(side: number, spacing: number, withAir = true, length = side, shared = false) {
  const world = fakeWorld();
  const rules = compileRules(STANDARD_CONTENT);
  const medium = new Entity('medium', 'object' as never);
  const reaction = new ReactionMediumComponent({
    rules,
    medium: createAir(rules.substances.length),
  });
  reaction.placement = { unit: UNIT, offset: [0, 0, 0] };
  if (withAir) {
    reaction.air = createAirGrid(rules, {
      size: [8 + 4 * Math.ceil(Math.max(0, length * spacing - 1.5) / 2 + 0.01) * 2, 10, 8],
      cellSize: 0.25,
      shared,
      origin: [-1 - Math.ceil(Math.max(0, length * spacing - 1.5) / 2 + 0.01), 0, -1],
      open: { sides: true, top: true },
      atmosphere: {
        temperature: 293.15,
        pressure: 101325,
        composition: { nitrogen: 0.79, oxygen: 0.21 },
      },
    });
    settleAir(rules, reaction.air);
  }
  medium.addComponent(reaction);
  world.addEntity(medium);
  const props: RigidProp[] = [];
  for (let i = 0; i < length; i++) {
    for (let j = 0; j < side; j++) {
      props.push({
        kind: 0,
        position: [
          (i - (length - 1) / 2) * spacing * UNIT,
          0.01,
          (j - (side - 1) / 2) * spacing * UNIT,
        ],
        rotation: [0, 0, 0, 1],
      });
    }
  }
  const field = createRigidProps(world, {
    label: 'leaves',
    unit: UNIT,
    kinds: [
      { id: 'leaf', halfExtents: [0.04, 0.001, 0.025], mass: 1e-3, air: {} as never, material },
    ],
    props,
  });
  field.addComponent(
    new ReactivePropsComponent({
      matter: [{ parts: [{ substance: 'wood', mass: 1e-3 }], area: 8e-3, gap: 1e-3 }],
    }),
  );
  const rigid = field.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
  const output = fieldOutput(new SharedArrayBuffer(outputBytes(props.length)), props.length);
  props.forEach((prop, index) => {
    // Lying flat, as it is drawn
    output.rows[index * ROW_FLOATS] = 1;
    output.rows[index * ROW_FLOATS + 5] = 1;
    output.rows[index * ROW_FLOATS + 10] = 1;
    output.rows[index * ROW_FLOATS + 3] = prop.position[0];
    output.rows[index * ROW_FLOATS + 7] = prop.position[1];
    output.rows[index * ROW_FLOATS + 11] = prop.position[2];
  });
  rigid.field = registeredField(0, output, props.length, undefined, () => {});
  const systems = [
    new ReactivePropsSystem(),
    new HeatFieldSystem(),
    new ReactionSystem(),
    new FlameViewSystem(),
  ];
  for (const system of systems) system.setWorld(world);
  const reactive = field.getComponent<ReactivePropsComponent>(ReactivePropsComponent.componentName);
  const run = (seconds: number) => {
    for (let i = 0; i < seconds * 60; i++) for (const system of systems) system.update(1 / 60);
  };
  const tintOf = (index: number) => {
    const { records } = field.getComponent<InstanceRenderComponent>(
      InstanceRenderComponent.componentName,
    ).batches[0];
    if (records.kind !== 'upload') throw new Error('no records');
    const at = rigid.slots[index] * MESH_INSTANCE_FLOATS + MESH_INSTANCE.params;
    return [records.data[at + 2], records.data[at + 3]];
  };
  return { world, field, rigid, reactive, reaction, systems, run, tintOf };
}

// The scene's reactions stepped by a world of their own, reached as another thread's is (what
// goes over is copied), the air stepped here on the CPU in place of the GPU
function elsewhere(reaction: ReactionMediumComponent) {
  const air = reaction.air!;
  const { rules } = reaction;
  let ties: ReadonlyMap<unknown, AirTie> = new Map();
  const drawn = new Map<unknown, AirDrawn>();
  const exchanged = new Map<unknown, number>();
  const stepper: AirStepper = {
    owed: 0,
    watch: () => {},
    setTies: (next) => (ties = next),
    addDraws: (draws: ReadonlyMap<unknown, AirDraw>) => {
      for (const [key, answer] of drawFromAir(rules, air, draws)) {
        const known = drawn.get(key);
        if (!known) drawn.set(key, answer);
        else {
          for (const [s, kg] of answer.masses) known.masses.set(s, (known.masses.get(s) ?? 0) + kg);
          for (const [s, kg] of answer.asked) known.asked.set(s, (known.asked.get(s) ?? 0) + kg);
          known.enthalpy += answer.enthalpy;
          known.draws += answer.draws;
        }
      }
    },
    addPushes: () => {},
    setForces: () => {},
    takeDrawn: () => {
      const taken = new Map(drawn);
      drawn.clear();
      return taken;
    },
    takeExchanged: () => {
      const taken = new Map(exchanged);
      exchanged.clear();
      return taken;
    },
    release: () => {},
  };
  const world = new ReactionWorld();
  let runs = 0;
  reaction.simulatedAir = () => stepper as never;
  reaction.reactions = new RemoteReactions(async () => ({
    run: async (input, transfer) => {
      runs++;
      return structuredClone(world.run(structuredClone(input, { transfer })));
    },
    release: () => {},
  }));
  // The air's own step for the time it is owed, after each of the scene's updates
  const advance = () => {
    if (!(stepper.owed > 0)) return;
    for (const [key, joules] of advanceAir(rules, air, stepper.owed, ties, undefined)) {
      exchanged.set(key, (exchanged.get(key) ?? 0) + joules);
    }
    stepper.owed = 0;
  };
  return { advance, runs: () => runs };
}

function heat(world: World, radius: number, seconds: number): Entity {
  return createHeatFieldEntity(world, {
    at: [0, 0, 0],
    region: { kind: 'cylinder', base: [0, 0, 0], radius, height: 5 },
    temperature: 1500,
    conductance: 60,
    seconds,
  });
}

describe('loose props as reacting matter', () => {
  it('does nothing while no heat is laid', () => {
    const { world, reactive, run } = scene(6, 0.05);
    run(1);
    expect(reactive.reacting.size).toBe(0);
    expect(world.getEntitiesWithComponents([ReactiveBodyComponent])).toHaveLength(0);
    expect(world.getEntitiesWithComponents([FlameViewComponent])).toHaveLength(0);
  });

  it('leaves the props alone where the air is not simulated', () => {
    const { world, reactive, run } = scene(10, 0.05, false);
    heat(world, 1, 2);
    run(1.2);
    expect(reactive.reacting.size).toBe(0);
    expect(world.getEntitiesWithComponents([ReactiveBodyComponent])).toHaveLength(0);
  });

  it('heats the air over the fire, which rises', () => {
    const { world, reaction, run } = scene(10, 0.05);
    const air = reaction.air!;
    run(0.5);
    expect(Math.abs(airVelocityAt(air, [0, 0.6, 0])[1])).toBeLessThan(1e-3);
    heat(world, 1, 2);
    run(3);
    expect(airVelocityAt(air, [0, 0.6, 0])[1]).toBeGreaterThan(0.2);
  });

  it('makes a carrier of each prop in the heat, and lights them', () => {
    const { world, reactive, rigid, run, tintOf } = scene(10, 0.05);
    // 1 world unit of world is 0.1 m: the leaves within it
    heat(world, 1, 2);
    run(1.2);
    const within = rigid.props.filter(
      (prop) => Math.hypot(prop.position[0], prop.position[2]) <= 1,
    );
    expect(within.length).toBeGreaterThan(4);
    expect(reactive.reacting.size).toBeGreaterThanOrEqual(within.length);
    expect(carriersOf(reactive)).toHaveLength(reactive.reacting.size);
    const burning = carriersOf(reactive).filter((prop) => prop.body.flame.power > 0);
    expect(burning.length).toBeGreaterThan(0);
    const fires = world
      .getEntitiesWithComponents([FlameViewComponent])
      .filter(
        (view) =>
          view.getComponent<Transform3DComponent>(Transform3DComponent.componentName).scale[1] >
          0.01,
      );
    expect(fires.length).toBeGreaterThan(0);
    const lit = [...reactive.reacting.keys()][0];
    expect(tintOf(lit)[1]).toBeGreaterThan(0);
  });

  it('has the props react that the heat reaches, as carriers of the field and no entities', () => {
    const { world, reactive, run } = scene(32, 0.4 / 32);
    heat(world, 10, 0.5);
    run(0.1);
    expect(reactive.reacting.size).toBe(1024);
    expect(carriersOf(reactive)).toHaveLength(1024);
    expect(world.getEntitiesWithComponents([ReactiveBodyComponent])).toHaveLength(0);
  });

  it('names every component of the package for the world to pool, and a body comes back as new', () => {
    expect(REACTION_COMPONENTS).toContain(ReactiveBodyComponent);
    const fresh = { masses: new Float64Array(1) } as never;
    const body = new ReactiveBodyComponent({ body: { masses: new Float64Array(2) } as never });
    body.room = [1, 1, 1];
    body.laid = [{ kind: 'bath', temperature: 900, conductance: 1 }];
    body.recreate({ body: fresh });
    expect(body.layers).toEqual([fresh]);
    expect(body.room).toBeUndefined();
    expect(body.laid).toEqual([]);
  });

  it('burns the props as well where the reactions are stepped on another thread', async () => {
    const { world, reactive, reaction, rigid, systems } = scene(10, 0.05, true, 10, true);
    const { advance, runs } = elsewhere(reaction);
    const frames = async (seconds: number) => {
      for (let i = 0; i < seconds * 60; i++) {
        for (const system of systems) system.update(1 / 60);
        advance();
        // What went over comes back before the next frame
        await new Promise((done) => setTimeout(done, 0));
      }
    };
    const field = heat(world, 1, 1);
    await frames(1);
    const store = reactive.carriers!;
    expect(runs()).toBeGreaterThan(30);
    expect(store.count).toBeGreaterThan(0);
    expect(store.count).toBe(reactive.reacting.size);
    let power = 0;
    for (let at = 0; at < store.count * store.stride; at += store.stride) {
      power += store.rows[at + PROP_ROW.power];
    }
    expect(power).toBeGreaterThan(10);
    expect(
      world
        .getEntitiesWithComponents([FlameViewComponent])
        .filter(
          (view) =>
            view.getComponent<Transform3DComponent>(Transform3DComponent.componentName).scale[1] >
            0.01,
        ).length,
    ).toBeGreaterThan(0);
    world.removeEntity(field);
    await frames(40);
    expect(reactive.reacting.size).toBe(0);
    expect(store.count).toBe(0);
    const gone = rigid.props.filter((prop) => prop.dormant).length;
    expect(gone + reactive.parked.size).toBeGreaterThan(4);
    // Each frame's input went over once the one before had come back
    expect(runs()).toBeGreaterThan(41 * 60 - 60);
  }, 120000);

  it('takes the burnt leaves out of the world or leaves them charred, and ends with no carrier', () => {
    const { world, reactive, rigid, run, tintOf } = scene(10, 0.05);
    const field = heat(world, 1, 1);
    run(1);
    world.removeEntity(field);
    run(40);
    expect(world.getEntitiesWithComponents([HeatFieldComponent])).toHaveLength(0);
    expect(reactive.reacting.size).toBe(0);
    expect(carriersOf(reactive)).toHaveLength(0);
    const fires = world
      .getEntitiesWithComponents([FlameViewComponent])
      .filter(
        (view) =>
          view.getComponent<Transform3DComponent>(Transform3DComponent.componentName).scale[1] >
          0.01,
      );
    expect(fires).toHaveLength(0);
    const gone = rigid.props.filter((prop) => prop.dormant).length;
    const charred = [...reactive.parked.keys()].filter((index) => tintOf(index)[1] > 0).length;
    expect(gone + charred).toBeGreaterThan(4);
    // The live props still hold the first slots
    const live = rigid.liveCounts()[0];
    rigid.props.forEach((prop, index) => {
      expect(rigid.slots[index] < live).toBe(!prop.dormant);
    });
  }, 60000);
});
