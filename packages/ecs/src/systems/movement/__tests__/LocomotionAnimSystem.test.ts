import { beforeEach, describe, expect, it } from 'vitest';
import { testTuning } from './tuning';
import { CharacterMovementComponent } from '../../../components/movement/CharacterMovementComponent';
import { LocomotionAnimComponent } from '../../../components/movement/LocomotionAnimComponent';
import { MoveIntentComponent } from '../../../components/movement/MoveIntentComponent';
import { AnimCurvesComponent } from '../../../components/rendering/AnimCurvesComponent';
import { AnimGraphComponent } from '../../../components/rendering/AnimGraphComponent';
import { World } from '../../../core/ecs/World';
import { LocomotionAnimSystem } from '../LocomotionAnimSystem';
import { animatorHash } from '@animation/clip/parameters';
import type { AnimGraphInstance } from '@animation/graph/program';

const NEW_TURN = animatorHash('isDuringNewTurnInsitu');
const TURN_PLAYED = animatorHash('turnAnimRootMotionPercent');
const deg = (degrees: number) => (degrees * Math.PI) / 180;

describe('LocomotionAnimSystem turn on the spot', () => {
  let world: World;
  let intent: MoveIntentComponent;
  let movement: CharacterMovementComponent;
  let curves: Map<number, number>;
  let params: Map<string, number | boolean>;
  let graphState: string;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new LocomotionAnimSystem());
    const character = world.createEntity('object');
    intent = world.createComponent(MoveIntentComponent, {}) as MoveIntentComponent;
    movement = world.createComponent(CharacterMovementComponent, {
      tuning: testTuning(),
    }) as CharacterMovementComponent;
    const locomotion = world.createComponent(LocomotionAnimComponent, {
      params: {
        turnInPlace: { face: 'face', angleA: 'a', angleB: 'b', onA: 'onA', again: 'again' },
        attack: 'attack',
        dodge: 'dodge',
        steer: 'steer',
      },
      continues: { attack_1_2: 'attack_1' },
    }) as LocomotionAnimComponent;
    const anim = world.createComponent(AnimGraphComponent, {}) as AnimGraphComponent;
    params = new Map();
    graphState = 'idle';
    anim.graph = {
      set: (name: string, value: number | boolean) => params.set(name, value),
      get state() {
        return graphState;
      },
    } as unknown as AnimGraphInstance;
    const curveComponent = world.createComponent(AnimCurvesComponent, {}) as AnimCurvesComponent;
    curves = curveComponent.values;
    for (const component of [intent, movement, locomotion, anim, curveComponent]) {
      character.addComponent(component);
    }
    world.addEntity(character);
  });

  // Facing +Z, asked to face the way at `degrees` to its left
  const face = (degrees: number) => {
    intent.face[0] = Math.sin(deg(degrees));
    intent.face[1] = Math.cos(deg(degrees));
  };

  it('holds the next turn’s angle in the state it enters, then the turn’s own in its window', async () => {
    face(120);
    await world.updateRender(1 / 60);
    expect(params.get('face')).toBeCloseTo(deg(120), 6);
    expect(params.get('onA')).toBe(false);
    expect(params.get('a')).toBeCloseTo(deg(120), 6);
    expect(params.has('b')).toBe(false);

    // The turn's clips come in: it is A's, and keeps following while its window is open
    curves.set(NEW_TURN, 1).set(TURN_PLAYED, 0);
    face(130);
    await world.updateRender(1 / 60);
    expect(params.get('onA')).toBe(true);
    expect(params.get('a')).toBeCloseTo(deg(130), 6);

    // Window closed: A holds, the angle waits in B
    curves.set(NEW_TURN, -0.01).set(TURN_PLAYED, 0.5);
    face(140);
    await world.updateRender(1 / 60);
    expect(params.get('a')).toBeCloseTo(deg(130), 6);
    expect(params.get('b')).toBeCloseTo(deg(140), 6);
  });

  it('warps the clips’ turn to land on the way to face once it holds still', async () => {
    face(120);
    curves.set(NEW_TURN, 1).set(TURN_PLAYED, 0.05);
    await world.updateRender(1 / 60);
    // The turn set out on 120°; half of it played, the body has turned 60° (still 60° to go)
    curves.set(NEW_TURN, -0.01).set(TURN_PLAYED, 0.5);
    movement.yaw = deg(60);
    await world.updateRender(1 / 60);
    expect(movement.rootTurnScale).toBeCloseTo(1, 6);
    expect(params.get('again')).toBe(false);
    // The way to face moved 15° further, then held: the rest of the turn plays 75 / 60 over
    face(135);
    await world.updateRender(1);
    expect(movement.rootTurnScale).toBeCloseTo(75 / 60, 6);
  });

  it('lets the clips turn at their own pace while the way to face swings, and asks for another turn when it got away', async () => {
    face(100);
    curves.set(NEW_TURN, 1).set(TURN_PLAYED, 0.05);
    await world.updateRender(1 / 60);
    curves.set(NEW_TURN, -0.01).set(TURN_PLAYED, 0.5);
    movement.yaw = deg(50);
    // Swinging 60° in a frame: 110° off, far past the 50° the turn has left
    face(160);
    await world.updateRender(1 / 60);
    expect(movement.rootTurnScale).toBe(1);
    expect(params.get('again')).toBe(true);
  });

  it('does not warp outside a turn', async () => {
    face(150);
    await world.updateRender(1);
    expect(movement.rootTurnScale).toBe(1);
    expect(params.get('again')).toBe(false);
  });

  it('holds an asked attack until the graph moves on to another state', async () => {
    intent.attack = true;
    await world.updateRender(1 / 60);
    expect(intent.attack).toBe(false);
    expect(params.get('attack')).toBe(true);
    // Not taken yet: held while the state lasts
    await world.updateRender(1 / 60);
    expect(params.get('attack')).toBe(true);
    // The graph took it
    graphState = 'attack_1';
    await world.updateRender(1 / 60);
    expect(params.get('attack')).toBe(false);
    // Asked again during the segment: waits for its end
    intent.attack = true;
    await world.updateRender(1 / 60);
    await world.updateRender(1);
    expect(params.get('attack')).toBe(true);
    graphState = 'attack_2';
    await world.updateRender(1 / 60);
    expect(params.get('attack')).toBe(false);
  });

  it('holds an ask across the parts of the action it was asked in', async () => {
    graphState = 'attack_1';
    await world.updateRender(1 / 60);
    intent.attack = true;
    intent.steer = true;
    await world.updateRender(1 / 60);
    graphState = 'attack_1_2';
    await world.updateRender(1 / 60);
    expect(params.get('attack')).toBe(true);
    expect(params.get('steer')).toBe(true);
    graphState = 'attack_2';
    await world.updateRender(1 / 60);
    expect(params.get('attack')).toBe(false);
  });

  it('turns a dodge asked on the move to the way asked as the graph takes it', async () => {
    intent.direction[0] = 1;
    intent.dodge = true;
    await world.updateRender(1 / 60);
    expect(params.get('dodge')).toBe(true);
    expect(movement.yaw).toBe(0);
    graphState = 'dodge_forward';
    await world.updateRender(1 / 60);
    expect(params.get('dodge')).toBe(false);
    expect(movement.yaw).toBeCloseTo(Math.PI / 2, 6);
  });

  it('does not turn a dodge asked in the air', async () => {
    movement.jumping = true;
    intent.direction[0] = 1;
    intent.dodge = true;
    await world.updateRender(1 / 60);
    graphState = 'land_idle_l';
    await world.updateRender(1 / 60);
    expect(movement.yaw).toBe(0);
  });

  it('holds a pressed direction until the graph moves on', async () => {
    intent.steer = true;
    await world.updateRender(1 / 60);
    expect(intent.steer).toBe(false);
    expect(params.get('steer')).toBe(true);
    await world.updateRender(1 / 60);
    expect(params.get('steer')).toBe(true);
    graphState = 'move';
    await world.updateRender(1 / 60);
    expect(params.get('steer')).toBe(false);
  });

  it('dodges backward without turning the body from the aim', async () => {
    intent.aim[1] = 1;
    intent.direction[1] = -1;
    intent.dodge = true;
    await world.updateRender(1 / 60);
    graphState = 'dodge_back';
    await world.updateRender(1 / 60);
    expect(movement.yaw).toBeCloseTo(0, 6);
    expect(Math.abs(movement.travelYaw!)).toBeCloseTo(Math.PI, 6);
    graphState = 'move';
    await world.updateRender(1 / 60);
    expect(movement.travelYaw).toBeUndefined();
  });
});

describe('LocomotionAnimSystem pace', () => {
  let world: World;
  let intent: MoveIntentComponent;
  let movement: CharacterMovementComponent;
  let params: Map<string, number | boolean>;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new LocomotionAnimSystem());
    const character = world.createEntity('object');
    intent = world.createComponent(MoveIntentComponent, {}) as MoveIntentComponent;
    movement = world.createComponent(CharacterMovementComponent, {
      tuning: testTuning({ lean: { scale: 0.5, rate: { walk: 4, run: 4, sprint: 4 } } }),
    }) as CharacterMovementComponent;
    const locomotion = world.createComponent(LocomotionAnimComponent, {
      params: { pace: 'pace', slowing: 'slowing', lean: 'lean' },
    }) as LocomotionAnimComponent;
    const anim = world.createComponent(AnimGraphComponent, {}) as AnimGraphComponent;
    params = new Map();
    anim.graph = {
      set: (name: string, value: number | boolean) => params.set(name, value),
      state: 'move',
    } as unknown as AnimGraphInstance;
    for (const component of [intent, movement, locomotion, anim]) character.addComponent(component);
    world.addEntity(character);
  });

  it('gives the code’s own pace, and whether it is over the asked gait’s speed', async () => {
    const { run, sprint } = movement.tuning.gaitSpeeds;
    intent.direction[1] = 1;
    intent.gait = 'run';
    movement.velocity[0] = 0;
    movement.velocity[1] = sprint;
    await world.updateRender(1 / 60);
    expect(params.get('pace')).toBeCloseTo(sprint, 6);
    expect(params.get('slowing')).toBe(true);

    movement.velocity[1] = run;
    await world.updateRender(1 / 60);
    expect(params.get('slowing')).toBe(false);

    // Let go, it stops rather than slows into a gait
    intent.direction[1] = 0;
    movement.velocity[1] = sprint;
    await world.updateRender(1 / 60);
    expect(params.get('slowing')).toBe(false);
  });

  it('leans into the facing’s turn on the ground, eased, at most fully, upright off it', async () => {
    intent.direction[1] = 1;
    intent.gait = 'run';
    movement.yawRate = 1;
    await world.updateRender(0.25);
    // A turn of 1 rad/s leans half way; a quarter second at 4 per second goes 1 − e^-1 of it
    expect(params.get('lean')).toBeCloseTo(0.5 * (1 - Math.exp(-1)), 6);
    movement.yawRate = -10;
    for (let i = 0; i < 60; i++) await world.updateRender(0.1);
    expect(params.get('lean')).toBeCloseTo(-1, 6);
    movement.airborne = true;
    for (let i = 0; i < 60; i++) await world.updateRender(0.1);
    expect(params.get('lean')).toBeCloseTo(0, 6);
  });
});
