import type { AnimationClip } from '@animation/clip/types';
import { compileAnimGraph } from '@animation/graph/program';
import type { EntityRenderVfxAsset } from '@renderer/assets/vfx/resources';
import { mat4, quat, vec3 } from 'gl-matrix';
import { beforeEach, describe, expect, it } from 'vitest';
import { SkillCastComponent } from '../../../components/combat/SkillCastComponent';
import {
  type ProjectileTemplate,
  type SkillSpawnAction,
  type SkillSpawnAnchor,
  type SkillSpawnLibrary,
  type SkillSpawnPoint,
  SkillSpawnsComponent,
} from '../../../components/combat/SkillSpawnsComponent';
import { SpawnedHostComponent } from '../../../components/combat/SpawnedHostComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { AnimGraphComponent } from '../../../components/rendering/AnimGraphComponent';
import { EntityRenderVfxComponent } from '../../../components/rendering/EntityRenderVfxComponent';
import { ParticleEffectComponent } from '../../../components/rendering/ParticleEffectComponent';
import {
  type SkillEffectAction,
  SkillEffectsComponent,
} from '../../../components/rendering/SkillEffectsComponent';
import type { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import { SkillEffectSystem } from '../../animation/SkillEffectSystem';
import { ParticleSimulationSystem } from '../../rendering/ParticleSimulationSystem';
import { effect, resources, system } from '../../rendering/particles/__tests__/fixtures';
import { SkillSpawnSystem } from '../SkillSpawnSystem';

const STEP = 1 / 30;
const ROOT = { node: 0, local: mat4.create() };

const root = (overrides: Partial<SkillSpawnPoint> = {}): SkillSpawnPoint => ({
  anchor: 'owner',
  mount: undefined,
  offset: [0, 0, 0],
  offsetIn: { kind: 'world' },
  grounded: false,
  ...overrides,
});

// An effect on its host's root for the whole of the host's cast
const glow: SkillEffectAction = {
  effect: 'glow',
  start: 0,
  end: Infinity,
  placement: {
    follow: true,
    mount: ROOT,
    unpackPointAfter: 0,
    unpackRotationAfter: 0,
    offset: [0, 0, 0],
    offsetAlong: { kind: 'direction' },
    offsetReversed: false,
    grounded: false,
    rotation: 'mount',
    rotationMount: ROOT,
    direction: 'none',
    directionReversed: false,
    selfRotation: quat.create(),
    scale: [1, 1, 1],
  },
  release: { byAction: false, interruptTime: 0, unpackPosition: true, unpackRotation: true },
  wornBy: 'host',
};

const shot: ProjectileTemplate = {
  id: 'shot',
  motion: { kind: 'straight' },
  speed: 6,
  speedCurve: () => 1,
  speedScaleWithDistance: undefined,
  finishOnReach: true,
  keepMoveOnReach: false,
  finishDuration: 0,
  finishDistance: 0,
  skill: 'projectile:shot',
  radius: 0.2,
  sounds: {},
  onHit: [],
  onReach: [],
};

describe('SkillSpawnSystem', () => {
  let world: World;
  let caster: Entity;
  let cast: SkillCastComponent;

  function setUp(actions: SkillSpawnAction[], library: Partial<SkillSpawnLibrary> = {}) {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new SkillSpawnSystem());
    world.addSystem(new SkillEffectSystem());
    world.addSystem(new ParticleSimulationSystem());
    caster = world.createEntity('object');
    // At x = 5, turned a quarter about y: its forward (+z) is world +x; 2 world units a metre
    caster.addComponent(
      world.createComponent(Transform3DComponent, {
        position: [5, 0, 0],
        rotation: [0, Math.PI / 2, 0],
        scale: [2, 2, 2],
      }),
    );
    cast = world.createComponent(SkillCastComponent, {}) as SkillCastComponent;
    caster.addComponent(cast);
    caster.addComponent(
      world.createComponent(SkillSpawnsComponent, {
        bySkill: new Map([['ult', actions]]),
        aims: new Map([['ult', vec3.fromValues(0, 0, 4)]]),
        library: {
          spawns: new Map(),
          effects: new Map([
            ['field', [glow]],
            [shot.skill, [glow]],
          ]),
          loaded: new Map([['glow', { effect: effect(system({ duration: 0.2 })), resources }]]),
          rendererVfx: new Map(),
          durations: new Map([['field', 0.5]]),
          models: new Map(),
          values: new Map(),
          ...library,
        },
      }),
    );
    world.addEntity(caster);
  }

  // The caster's cast at `elapsed`, one frame of STEP
  async function at(elapsed: number) {
    cast.elapsed = elapsed;
    await world.updateRender(STEP);
  }

  const hosts = () => world.getEntitiesWithComponents([SpawnedHostComponent]);
  const pointOf = (entity: Entity) =>
    Array.from(
      mat4.getTranslation(
        vec3.create(),
        entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName).parentMatrix!,
      ),
      (v) => +v.toFixed(4) + 0,
    );

  beforeEach(() =>
    setUp([
      {
        kind: 'entity',
        start: 2 * STEP,
        entity: { id: 'field', lifetime: 0.5, tags: [] },
        skill: 'field',
        at: root({ offset: [0, 0, 1], offsetIn: { kind: 'mount' } }),
        facing: { kind: 'forward', of: 'source' },
        clampToXZ: false,
        rotationOffset: quat.create(),
      },
    ]),
  );

  it('bears an entity on the frame the cast reaches the action, where it says', async () => {
    cast.begin('ult');
    await at(STEP);
    expect(hosts()).toHaveLength(0);
    await at(2 * STEP);
    const [field] = hosts();
    expect(field).toBeDefined();
    // A metre along the caster's forward, in its units
    expect(pointOf(field)).toEqual([7, 0, 0]);
    const spawned = field.getComponent<SpawnedHostComponent>(SpawnedHostComponent.componentName);
    expect(spawned.source).toBe(caster.id);
    expect(spawned.unit).toBeCloseTo(2);
    expect(field.getComponent<SkillCastComponent>(SkillCastComponent.componentName).skill).toBe(
      'field',
    );
  });

  it('bears an entity as old as the cast is past its birth, so it dies on time', async () => {
    cast.begin('ult');
    await at(2 * STEP + 0.3);
    const [field] = hosts();
    const { age } = field.getComponent<SpawnedHostComponent>(SpawnedHostComponent.componentName);
    expect(age).toBeCloseTo(0.3);
  });

  it('plays the spawned entity’s skill effects on it, with no skeleton', async () => {
    cast.begin('ult');
    await at(2 * STEP);
    await at(3 * STEP);
    const effects = world.getEntitiesWithComponents([ParticleEffectComponent]);
    expect(effects).toHaveLength(1);
    const [field] = hosts();
    expect(
      field.getComponent<SkillEffectsComponent>(SkillEffectsComponent.componentName).spawned,
    ).toHaveLength(1);
  });

  it('finishes the entity when its lifetime runs out and removes it once its effects are gone', async () => {
    cast.begin('ult');
    await at(2 * STEP);
    const [field] = hosts();
    const spawned = field.getComponent<SpawnedHostComponent>(SpawnedHostComponent.componentName);
    for (let i = 0; i < 14; i++) await at(3 * STEP);
    expect(spawned.finished).toBe(false);
    for (let i = 0; i < 2; i++) await at(3 * STEP);
    expect(spawned.finished).toBe(true);
    for (let i = 0; i < 60 && hosts().length > 0; i++) await at(3 * STEP);
    expect(hosts()).toHaveLength(0);
  });

  it('keeps a following entity on the source’s mount as the source moves', async () => {
    setUp([
      {
        kind: 'entity',
        start: 0,
        entity: { id: 'field', lifetime: 1, tags: [], follows: { mount: ROOT, rotation: true } },
        skill: 'field',
        at: root({ offset: [0, 0, 1], offsetIn: { kind: 'mount' } }),
        facing: { kind: 'forward', of: 'source' },
        clampToXZ: false,
        rotationOffset: quat.create(),
      },
    ]);
    cast.begin('ult');
    await at(0);
    const [field] = hosts();
    expect(pointOf(field)).toEqual([7, 0, 0]);
    const transform = caster.getComponent<Transform3DComponent>(Transform3DComponent.componentName);
    transform.setPosition([5, 0, 3]);
    await at(STEP);
    expect(pointOf(field)).toEqual([7, 0, 3]);
  });

  it('shows the entity’s model and drives its Animator from the entity’s own skill', async () => {
    const program = compileAnimGraph({
      name: 'sheep',
      params: { go: { type: 'trigger' } },
      root: {
        kind: 'stateMachine',
        entry: 'rest',
        states: { rest: { kind: 'empty' }, move: { kind: 'clip', clip: 'move', loop: true } },
        transitions: [{ from: 'rest', to: 'move', when: [{ trigger: 'go' }], duration: 0 }],
      },
    });
    setUp(
      [
        {
          kind: 'entity',
          start: 0,
          entity: { id: 'field', lifetime: 1, tags: [] },
          skill: 'field',
          at: root(),
          facing: { kind: 'forward', of: 'source' },
          clampToXZ: false,
          rotationOffset: quat.create(),
        },
      ],
      {
        spawns: new Map([
          ['field', [{ kind: 'animator', start: STEP, set: { kind: 'trigger', param: 'go' } }]],
        ]),
        models: new Map([['field', { assetId: 'sheep', skinned: false, program, scale: 1 }]]),
      },
    );
    cast.begin('ult');
    await at(0);
    const [field] = hosts();
    const graph = field.getComponent<AnimGraphComponent>(AnimGraphComponent.componentName).graph!;
    expect(graph.state).toBe('rest');
    for (let i = 0; i < 3; i++) await at(STEP);
    const move: AnimationClip = {
      name: 'move',
      duration: 1,
      channels: [],
      samplers: [],
      parameters: [],
      objects: { activation: [], blendShapes: [] },
      events: [],
    };
    graph.advance(STEP, (name) => (name === 'move' ? move : undefined));
    expect(graph.state).toBe('move');
  });

  it('launches a projectile at the skill’s aim and retires it on reaching', async () => {
    setUp([
      {
        kind: 'projectile',
        start: 0,
        projectile: shot,
        from: root(),
        to: root({ anchor: 'target' }),
      },
    ]);
    cast.begin('ult');
    await at(0);
    const [projectile] = hosts();
    const spawned = projectile.getComponent<SpawnedHostComponent>(
      SpawnedHostComponent.componentName,
    );
    expect(pointOf(projectile)).toEqual([5, 0, 0]);
    // The aim: 4 m along the caster's forward, 8 world units; 6 m/s is 0.4 units a frame
    for (let i = 0; i < 10; i++) await at(STEP);
    expect(pointOf(projectile)).toEqual([9, 0, 0]);
    for (let i = 0; i < 10; i++) await at(STEP);
    expect(spawned.finished).toBe(false);
    for (let i = 0; i < 2; i++) await at(STEP);
    expect(spawned.finished).toBe(true);
    expect(Array.from(spawned.flight!.position, (v) => +v.toFixed(4) + 0)).toEqual([13, 0, 0]);
    for (let i = 0; i < 60 && hosts().length > 0; i++) await at(STEP);
    expect(hosts()).toHaveLength(0);
  });

  it('finishes its host on a finish action', async () => {
    setUp(
      [
        {
          kind: 'entity',
          start: 0,
          entity: { id: 'field', lifetime: Infinity, tags: [] },
          skill: 'field',
          at: root(),
          facing: { kind: 'world' },
          clampToXZ: false,
          rotationOffset: quat.create(),
        },
      ],
      { spawns: new Map([['field', [{ kind: 'finish', start: 0.25, of: 'owner' }]]]) },
    );
    cast.begin('ult');
    await at(0);
    const [field] = hosts();
    const spawned = field.getComponent<SpawnedHostComponent>(SpawnedHostComponent.componentName);
    for (let i = 0; i < 3; i++) await at(STEP);
    expect(spawned.finished).toBe(false);
    for (let i = 0; i < 5; i++) await at(STEP);
    expect(spawned.finished).toBe(true);
  });

  it('runs the finish action a long frame passes on its way past the timeline’s end', async () => {
    setUp(
      [
        {
          kind: 'entity',
          start: 0,
          entity: { id: 'field', lifetime: Infinity, tags: [] },
          skill: 'field',
          at: root(),
          facing: { kind: 'world' },
          clampToXZ: false,
          rotationOffset: quat.create(),
        },
      ],
      { spawns: new Map([['field', [{ kind: 'finish', start: 0.25, of: 'owner' }]]]) },
    );
    cast.begin('ult');
    await at(0);
    const [field] = hosts();
    const spawned = field.getComponent<SpawnedHostComponent>(SpawnedHostComponent.componentName);
    // One frame past both the finish (0.25 s) and the field skill's end (0.5 s)
    cast.elapsed = 1;
    await world.updateRender(1);
    expect(spawned.finished).toBe(true);
  });

  it('finishes the entities it spawned that a later action finds by their tags', async () => {
    const field = (tags: number[]): SkillSpawnAction => ({
      kind: 'entity',
      start: 0,
      entity: { id: 'field', lifetime: Infinity, tags },
      skill: 'field',
      at: root(),
      facing: { kind: 'world' },
      clampToXZ: false,
      rotationOffset: quat.create(),
    });
    setUp([
      field([1, 7]),
      field([1]),
      {
        kind: 'find',
        start: 0.25,
        key: 'Sheep',
        center: 'owner',
        grounded: false,
        direction: { kind: 'world' },
        finder: { kind: 'spawned', by: 'owner', tags: [7] },
      },
      { kind: 'finish', start: 0.25, of: { context: 'Sheep' } },
    ]);
    cast.begin('ult');
    await at(0);
    const finished = () =>
      hosts().map(
        (host) =>
          host.getComponent<SpawnedHostComponent>(SpawnedHostComponent.componentName).finished,
      );
    expect(finished()).toEqual([false, false]);
    await at(0.3);
    expect(finished()).toEqual([true, false]);
  });

  it('bears an entity on a point the cast found, taking the branch no hostile entity allows', async () => {
    const field = (at: SkillSpawnPoint): SkillSpawnAction => ({
      kind: 'entity',
      start: 0,
      entity: { id: 'field', lifetime: 0.5, tags: [] },
      skill: 'field',
      at,
      facing: { kind: 'world' },
      clampToXZ: false,
      rotationOffset: quat.create(),
    });
    setUp([
      {
        kind: 'branch',
        start: 0,
        when: [{ of: { kind: 'find', finder: { kind: 'hostile' } }, compare: 'ge', than: 1 }],
        then: [{ kind: 'keep', start: 0, key: 'pos', from: 'target' }],
        else: [
          {
            kind: 'find',
            start: 0,
            key: 'main',
            center: 'source',
            grounded: false,
            direction: { kind: 'world' },
            finder: { kind: 'mainCharacter' },
          },
          {
            kind: 'find',
            start: 0,
            key: 'pos',
            center: { context: 'main' },
            grounded: true,
            direction: { kind: 'forward', of: { context: 'main' } },
            finder: { kind: 'point', offset: [0, 1, 6], rotation: quat.create() },
          },
        ],
      },
      field(root({ anchor: { context: 'pos' } })),
    ]);
    cast.begin('ult');
    await at(0);
    const [spawned] = hosts();
    // From the center on the ground, 6 m along the caster's forward (world +x) and 1 m up, at
    // 2 units a metre
    expect(pointOf(spawned)).toEqual([17, 2, 0]);
  });

  it('takes the branch a hostile entity allows', async () => {
    setUp([
      {
        kind: 'branch',
        start: 0,
        when: [{ of: { kind: 'find', finder: { kind: 'hostile' } }, compare: 'ge', than: 1 }],
        then: [{ kind: 'keep', start: 0, key: 'pos', from: 'target' }],
        else: [{ kind: 'keep', start: 0, key: 'pos', from: 'owner' }],
      },
      {
        kind: 'entity',
        start: 0,
        entity: { id: 'field', lifetime: 0.5, tags: [] },
        skill: 'field',
        at: root({ anchor: { context: 'pos' } }),
        facing: { kind: 'world' },
        clampToXZ: false,
        rotationOffset: quat.create(),
      },
    ]);
    const enemy = world.createEntity('enemy');
    enemy.addComponent(world.createComponent(Transform3DComponent, { position: [0, 0, 9] }));
    world.addEntity(enemy);
    cast.begin('ult');
    await at(0);
    const [spawned] = hosts();
    // The aim: 4 m along the caster's forward
    expect(pointOf(spawned)).toEqual([13, 0, 0]);
  });

  it('keeps an entity, or the place it stood at', async () => {
    setUp([
      { kind: 'keep', start: 0, key: 'entity', from: 'owner' },
      { kind: 'keep', start: 0, key: 'place', from: 'owner', placed: true },
    ]);
    cast.begin('ult');
    await at(0);
    const { context } = caster.getComponent<SkillSpawnsComponent>(
      SkillSpawnsComponent.componentName,
    );
    expect(context.get('entity')).toEqual([{ entity: caster.id }]);
    const [place] = context.get('place')!;
    expect('point' in place && [...place.point]).toEqual([5, 0, 0]);
  });

  it('branches on a value the cast wrote and on a distance', async () => {
    const field = (from: SkillSpawnAnchor): SkillSpawnAction => ({
      kind: 'entity',
      start: 0,
      entity: { id: 'field', lifetime: 0.5, tags: [] },
      skill: 'field',
      at: root({ anchor: from }),
      facing: { kind: 'world' },
      clampToXZ: false,
      rotationOffset: quat.create(),
    });
    setUp(
      [
        // The aim stands 4 m from the caster
        {
          kind: 'branch',
          start: 0,
          when: [{ distance: { from: 'owner', to: 'target' }, compare: 'lt', than: 5 }],
          then: [{ kind: 'value', start: 0, key: 'near', operation: 'add', operand: 2 }],
          else: [],
        },
        {
          kind: 'branch',
          start: 0,
          when: [{ value: 'near', compare: 'eq', than: 3 }],
          then: [field('target')],
          else: [field('owner')],
        },
      ],
      { values: new Map([['ult', new Map([['near', 1]])]]) },
    );
    cast.begin('ult');
    await at(0);
    const [spawned] = hosts();
    expect(pointOf(spawned)).toEqual([13, 0, 0]);
  });

  it('plays and stops an effect’s render VFX on the entity kept under a key', async () => {
    const hide = { effect: { name: 'hide' } } as EntityRenderVfxAsset;
    setUp(
      [
        {
          kind: 'entity',
          start: 0,
          entity: { id: 'field', lifetime: 5, tags: [] },
          key: 'double',
          skill: undefined,
          at: root(),
          facing: { kind: 'forward', of: 'source' },
          clampToXZ: false,
          rotationOffset: quat.create(),
        },
        { kind: 'wear', start: 0, end: 0.5, effect: 'cloak', on: { context: 'double' } },
      ],
      {
        loaded: new Map([['cloak', { effect: { ...effect(), entityVfx: ['hide'] }, resources }]]),
        rendererVfx: new Map([['hide', hide]]),
        models: new Map([
          ['field', { assetId: 'model', skinned: false, scale: 1, program: undefined }],
        ]),
      },
    );
    cast.begin('ult');
    await at(0);
    const [double] = hosts();
    const vfx = double.getComponent<EntityRenderVfxComponent>(
      EntityRenderVfxComponent.componentName,
    );
    expect(vfx.effects.get('hide')).toBe(hide);
    expect(vfx.timeline).toMatchObject([
      { kind: 'play', name: 'hide', at: 0, owner: 'cloak' },
      { kind: 'stop', name: 'hide', at: 0.5, owner: 'cloak' },
    ]);
  });
});
