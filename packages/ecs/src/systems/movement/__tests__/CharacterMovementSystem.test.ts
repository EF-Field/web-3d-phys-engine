import { beforeEach, describe, expect, it } from 'vitest';
import { SkillCastComponent } from '../../../components/combat/SkillCastComponent';
import { SkillMovesComponent } from '../../../components/combat/SkillMovesComponent';
import { CharacterMovementComponent } from '../../../components/movement/CharacterMovementComponent';
import { MoveIntentComponent } from '../../../components/movement/MoveIntentComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { AnimCurvesComponent } from '../../../components/rendering/AnimCurvesComponent';
import { RootMotionComponent } from '../../../components/rendering/RootMotionComponent';
import { World } from '../../../core/ecs/World';
import { CharacterMovementSystem } from '../CharacterMovementSystem';
import { NECK_TURN } from '../facing';
import { testTuning } from './tuning';
import { animatorHash } from '@animation/clip/parameters';
import { quat, vec3 } from 'gl-matrix';

describe('CharacterMovementSystem', () => {
  let world: World;
  let intent: MoveIntentComponent;
  let movement: CharacterMovementComponent;
  let transform: Transform3DComponent;
  let motion: RootMotionComponent;
  let curves: AnimCurvesComponent;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new CharacterMovementSystem());
    const character = world.createEntity('object');
    // Drawn at twice its size, its feet off its origin
    transform = world.createComponent(Transform3DComponent, {
      position: [0, 0, 0],
      scale: [2, 2, 2],
    }) as Transform3DComponent;
    intent = world.createComponent(MoveIntentComponent, {}) as MoveIntentComponent;
    movement = world.createComponent(CharacterMovementComponent, {
      tuning: testTuning(),
      pivot: [1, 0, 2],
    }) as CharacterMovementComponent;
    motion = world.createComponent(RootMotionComponent, {}) as RootMotionComponent;
    curves = world.createComponent(AnimCurvesComponent, {}) as AnimCurvesComponent;
    for (const component of [transform, intent, movement, motion, curves]) {
      character.addComponent(component);
    }
    world.addEntity(character);
  });

  // Where the pivot is drawn
  const feet = () =>
    vec3.transformMat4(
      vec3.create(),
      movement.pivot,
      transform.getWorldMatrix(new Float32Array(16)),
    );

  it('speeds up to the gait and travels along its facing, at its drawn scale', async () => {
    intent.direction[1] = 1;
    await world.updateRender(0.25);
    expect(movement.speed).toBeCloseTo(2, 6);
    // 2 units/s for a quarter second, twice the size: 1 unit along +Z from the feet at [2, 0, 4]
    expect(Array.from(feet())).toEqual([2, 0, 5].map((v) => expect.closeTo(v, 5)));
    await world.updateRender(0.5);
    expect(movement.speed).toBeCloseTo(4, 6);
  });

  it('eases its facing toward the asked direction while travelling along its velocity', async () => {
    intent.direction[0] = 1;
    intent.gait = 'walk';
    await world.updateRender(0.05);
    const first = movement.yaw;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(Math.PI / 2);
    // The velocity points where asked at once; the facing lags behind it
    expect(feet()[0]).toBeGreaterThan(2);
    expect(feet()[2]).toBeCloseTo(4, 6);
    let previous = first;
    for (let i = 0; i < 40; i++) {
      await world.updateRender(0.05);
      expect(movement.yaw).toBeGreaterThanOrEqual(previous);
      expect(movement.yaw).toBeLessThanOrEqual(Math.PI / 2);
      previous = movement.yaw;
    }
    expect(movement.yaw).toBe(Math.PI / 2);
    expect(transform.rotation[1]).toBeCloseTo(Math.PI / 2, 6);
    expect(feet()[1]).toBeCloseTo(0, 6);
  });

  it('shortens the smooth time while the ask is young', async () => {
    const eased = async (byMoveTime?: (seconds: number) => number) => {
      movement.tuning = testTuning({ rotationSmoothByMoveTime: byMoveTime });
      movement.yaw = 0;
      movement.yawRate = 0;
      movement.moveTime = 0;
      intent.direction[0] = 1;
      await world.updateRender(0.05);
      return movement.yaw;
    };
    const plain = await eased();
    expect(await eased(() => 0.5)).toBeGreaterThan(plain);
  });

  it('turns a cast to its aim as it begins, whatever the clips turn, and only then', async () => {
    const cast = world.createComponent(SkillCastComponent, {}) as SkillCastComponent;
    world.getEntitiesWithComponents([MoveIntentComponent])[0].addComponent(cast);
    intent.aim[0] = 1;
    await world.updateRender(0.05);
    expect(movement.yaw).toBeCloseTo(Math.PI / 2 - NECK_TURN, 6);
    cast.begin('attack');
    curves.values.set(animatorHash('RootMotionWeight'), 1);
    quat.fromEuler(motion.rotation, 0, 1, 0);
    for (let i = 0; i < 30; i++) await world.updateRender(1 / 60);
    // A quarter turn to the aim, and the clips' degree a frame on top from there
    expect(movement.yaw).toBeCloseTo(Math.PI / 2 + (29 * Math.PI) / 180, 3);
  });

  it('keeps the body under a head that looks round, and carries a cast with it', async () => {
    const cast = world.createComponent(SkillCastComponent, {}) as SkillCastComponent;
    world.getEntitiesWithComponents([MoveIntentComponent])[0].addComponent(cast);
    intent.aim[1] = -1;
    await world.updateRender(1 / 60);
    expect(Math.abs(movement.yaw)).toBeCloseTo(Math.PI - NECK_TURN, 6);
    cast.begin('attack');
    for (let i = 0; i < 60; i++) await world.updateRender(1 / 60);
    expect(Math.abs(movement.yaw)).toBeCloseTo(Math.PI, 3);
    intent.aim[0] = 1;
    intent.aim[1] = 0;
    await world.updateRender(1 / 60);
    expect(movement.yaw).toBeCloseTo(Math.PI / 2, 3);
  });

  it('goes sideways and backward without turning from the aim, at the strafe speed', async () => {
    movement.tuning = { ...testTuning(), strafeSpeed: 1 };
    intent.aim[1] = 1;
    const go = async (x: number, z: number) => {
      intent.direction[0] = x;
      intent.direction[1] = z;
      for (let i = 0; i < 120; i++) await world.updateRender(1 / 60);
    };
    await go(0, -1);
    expect(movement.yaw).toBeCloseTo(0, 6);
    expect(movement.velocity[1]).toBeCloseTo(-1, 2);
    await go(Math.SQRT1_2, -Math.SQRT1_2);
    expect(movement.yaw).toBeCloseTo(0, 6);
    expect(movement.velocity[0]).toBeCloseTo(0.5, 2);
    // Within the neck's reach it faces the way it goes, at the gait
    await go(Math.SQRT1_2, Math.SQRT1_2);
    expect(movement.yaw).toBeCloseTo(Math.PI / 4, 3);
    expect(movement.speed).toBeGreaterThan(2);
  });

  it('slows to a stop without an intent', async () => {
    intent.direction[1] = 1;
    await world.updateRender(0.5);
    intent.direction[1] = 0;
    await world.updateRender(0.25);
    expect(movement.speed).toBeCloseTo(2, 6);
    await world.updateRender(1);
    expect(movement.speed).toBe(0);
  });

  it('takes the clips’ root motion by their RootMotionWeight, turning with it', async () => {
    // A quarter turn to the left and half a unit ahead, in the character's own frame
    vec3.set(motion.translation, 0, 0, 0.5);
    quat.setAxisAngle(motion.rotation, [0, 1, 0], Math.PI / 2);
    await world.updateRender(0.1);
    // Weight 0: the code's, standing still
    expect(Array.from(feet())).toEqual([2, 0, 4].map((v) => expect.closeTo(v, 5)));
    expect(movement.yaw).toBe(0);

    curves.values.set(animatorHash('RootMotionWeight'), 1);
    await world.updateRender(0.1);
    // The origin half a unit (at twice the size) ahead, the feet turned about it
    expect(movement.yaw).toBeCloseTo(Math.PI / 2, 6);
    expect(Array.from(feet())).toEqual([4, 0, -1].map((v) => expect.closeTo(v, 5)));
    expect(movement.speed).toBeCloseTo(5, 5);

    // A warped turn plays its yaw that many times over
    movement.rootTurnScale = 0.5;
    await world.updateRender(0.1);
    expect(movement.yaw).toBeCloseTo((3 * Math.PI) / 4, 6);
  });

  it('comes out of a clip’s root motion at its own speed, not the clip’s', async () => {
    intent.direction[1] = 1;
    await world.updateRender(0.5);
    expect(movement.speed).toBeCloseTo(4, 6);
    // A dash carries it 10 units/s ahead (5 at twice the size)
    vec3.set(motion.translation, 0, 0, 0.5);
    curves.values.set(animatorHash('RootMotionWeight'), 1);
    await world.updateRender(0.05);
    expect(movement.speed).toBeCloseTo(10, 5);
    vec3.set(motion.translation, 0, 0, 0);
    curves.values.set(animatorHash('RootMotionWeight'), 0);
    await world.updateRender(0.05);
    expect(movement.speed).toBeCloseTo(4, 6);
  });

  it('jumps after its delay with the takeoff speed, flies and lands', async () => {
    // 1 unit high under 8 units/s²: off the ground at 4 units/s, back down a second later
    movement.tuning = testTuning({ jumpHeight: 1, jumpDelay: 0.25 });
    intent.direction[1] = 1;
    await world.updateRender(0.5);
    expect(movement.speed).toBeCloseTo(4, 6);

    intent.jump = true;
    const z0 = feet()[2];
    await world.updateRender(0.25);
    expect(intent.jump).toBe(false);
    expect(movement.jumping).toBe(true);
    // Held through the delay
    expect(feet()[1]).toBeCloseTo(0, 6);
    expect(feet()[2]).toBeCloseTo(z0, 6);
    // Leaves along the ask at the run's takeoff speed
    expect(movement.velocity[1]).toBeCloseTo(3, 6);

    // Let go in the air: slows at the air's deceleration, and does not turn
    intent.direction[1] = 0;
    await world.updateRender(0.5);
    expect(movement.airborne).toBe(true);
    // At the top, twice the size
    expect(feet()[1]).toBeCloseTo(2, 5);
    expect(movement.yaw).toBe(0);
    expect(movement.velocity[1]).toBeCloseTo(2, 6);

    await world.updateRender(0.6);
    expect(movement.jumping).toBe(false);
    expect(feet()[1]).toBe(0);
  });

  it('takes a jump asked just before landing on landing', async () => {
    movement.tuning = testTuning({ jumpHeight: 1, jumpBufferTime: 0.2 });
    intent.jump = true;
    await world.updateRender(0.9);
    expect(movement.airborne).toBe(true);
    intent.jump = true;
    await world.updateRender(0.15);
    expect(movement.jumping).toBe(false);
    // Landed at 1 s, and off again on the next frame from the buffered ask
    await world.updateRender(0.01);
    expect(movement.jumping).toBe(true);
  });

  it('under a diving skill follows its clips, height included, then drops straight', async () => {
    movement.tuning = testTuning({ jumpHeight: 1, jumpDelay: 0 });
    const cast = world.createComponent(SkillCastComponent, {}) as SkillCastComponent;
    const moves = world.createComponent(SkillMovesComponent, {
      bySkill: new Map(),
      dives: new Map([['plunge', { start: 0.5, descends: true, speed: 10 }]]),
    }) as SkillMovesComponent;
    const [character] = world.getEntitiesWithComponents([MoveIntentComponent]);
    character.addComponent(cast);
    character.addComponent(moves);
    intent.direction[1] = 1;
    intent.jump = true;
    await world.updateRender(0.25);
    expect(movement.airborne).toBe(true);
    const height = movement.height;
    const z = feet()[2];

    // The clip rises and moves forward (drawn at twice its size): the character goes with it,
    // not with gravity
    cast.begin('plunge');
    vec3.set(motion.translation, 0, 0.2, 0.1);
    curves.values.set(animatorHash('RootMotionWeight'), 1);
    await world.updateRender(0.1);
    expect(movement.height).toBeCloseTo(height + 0.2, 6);
    expect(feet()[2]).toBeCloseTo(z + 0.2, 6);

    // A clip that moves nothing: a straight drop at the dive's speed
    vec3.set(motion.translation, 0, 0, 0);
    curves.values.set(animatorHash('RootMotionWeight'), 0);
    await world.updateRender(0.05);
    expect(movement.height).toBeCloseTo(height + 0.2 - 0.5, 6);
    expect(feet()[2]).toBeCloseTo(z + 0.2, 6);
    await world.updateRender(1);
    expect(movement.jumping).toBe(false);
    expect(feet()[1]).toBe(0);
  });

  it('drops straight once the start of a dive is over whose clips never bring it down', async () => {
    movement.tuning = testTuning({ jumpHeight: 1, jumpDelay: 0 });
    const cast = world.createComponent(SkillCastComponent, {}) as SkillCastComponent;
    const moves = world.createComponent(SkillMovesComponent, {
      bySkill: new Map(),
      dives: new Map([['plunge', { start: 0.5, descends: false, speed: 10 }]]),
    }) as SkillMovesComponent;
    const [character] = world.getEntitiesWithComponents([MoveIntentComponent]);
    character.addComponent(cast);
    character.addComponent(moves);
    intent.jump = true;
    await world.updateRender(0.25);
    const height = movement.height;

    cast.begin('plunge');
    vec3.set(motion.translation, 0, 0, 0);
    curves.values.set(animatorHash('RootMotionWeight'), 1);
    await world.updateRender(0.1);
    expect(movement.height).toBe(height);

    cast.elapsed = 0.5;
    await world.updateRender(0.05);
    expect(movement.height).toBeCloseTo(height - 0.5, 6);
    await world.updateRender(1);
    expect(movement.jumping).toBe(false);
  });
});
