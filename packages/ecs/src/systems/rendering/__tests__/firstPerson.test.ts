import { beforeEach, describe, expect, it } from 'vitest';
import { vec3 } from 'gl-matrix';
import { NECK_TURN } from '../../movement/facing';
import { PlayerControlComponent } from '../../../components/movement/PlayerControlComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { EyesComponent } from '../../../components/rendering/EyesComponent';
import { SkeletonComponent } from '../../../components/rendering/SkeletonComponent';
import { ActiveCameraTag } from '../../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../../components/rendering/camera/Camera3DComponent';
import { CameraControlComponent } from '../../../components/rendering/camera/CameraControlComponent';
import {
  type PlayingSkillCamera,
  SkillCameraComponent,
} from '../../../components/rendering/camera/SkillCameraComponent';
import type { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import { CameraModeManager } from '../CameraModeManager';
import { firstPersonCamera, firstPersonSettings, headAround, setFollowView } from '../firstPerson';
import { FollowCameraSystem } from '../FollowCameraSystem';

const FRAME = 1 / 60;

describe('first person', () => {
  let world: World;
  let camera: Entity;
  let lens: Camera3DComponent;
  let character: Entity;
  let body: Transform3DComponent;
  let follow: FollowCameraSystem;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    follow = new FollowCameraSystem();
    character = world.createEntity('object');
    body = world.createComponent(Transform3DComponent, {
      position: [10, 0, 0],
      scale: [2, 2, 2],
    }) as Transform3DComponent;
    const skeleton = world.createComponent(SkeletonComponent, {}) as SkeletonComponent;
    // One node, the head: 1.5 up
    skeleton.worldMatrices = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.5, 0, 1]);
    character.addComponent(body);
    character.addComponent(skeleton);
    character.addComponent(world.createComponent(PlayerControlComponent, {}));
    character.addComponent(
      world.createComponent(EyesComponent, { node: 0, point: [0, 0.05, 0.1], head: new Set([3]) }),
    );
    world.addEntity(character);
    camera = world.createEntity('camera');
    lens = world.createComponent(Camera3DComponent, {}) as Camera3DComponent;
    lens.fov = 30;
    camera.addComponent(lens);
    camera.addComponent(world.createComponent(Transform3DComponent, { position: [0, 0, 0] }));
    camera.addComponent(world.createComponent(CameraControlComponent, { mode: 'orbit' }));
    camera.addComponent(world.createComponent(ActiveCameraTag, {}));
    world.addEntity(camera);
    CameraModeManager.switchToFollowMode(
      world,
      camera,
      { target: character.id, offset: [0, 1.5, 0] },
      { yaw: Math.PI, pitch: 0 },
    );
    // Not added to the world: its init listens to the document's wheel
    follow.setWorld(world);
  });

  const place = () =>
    camera.getComponent<Transform3DComponent>(Transform3DComponent.componentName).getPosition();
  const near = (values: readonly number[]) => values.map((v) => expect.closeTo(v, 4));

  it('stands at the eyes and looks the way the third person did', () => {
    expect(setFollowView(world, camera, 'first')).toBe(true);
    follow.update(FRAME);
    expect([...place()]).toEqual(near([10, 3.1, 0.2]));
    expect([...lens.getTarget()]).toEqual(near([10, 3.1, 1.2]));
  });

  it('looks over the shoulder from the back of the head', () => {
    setFollowView(world, camera, 'first');
    camera
      .getComponent<CameraControlComponent>(CameraControlComponent.componentName)
      .getFollowState()!.yaw = 0;
    follow.update(FRAME);
    expect([...place()]).toEqual(near([10, 3.1, -0.2]));
    expect(headAround(character, firstPersonCamera(world))).toBeDefined();
  });

  it('keeps up with a moving body', () => {
    setFollowView(world, camera, 'first');
    follow.update(FRAME);
    body.setPosition([10, 0, 5]);
    follow.update(FRAME);
    expect([...place()]).toEqual(near([10, 3.1, 5.2]));
  });

  it('has its own lens, and gives the old one back however it ends', () => {
    setFollowView(world, camera, 'first');
    follow.update(FRAME);
    expect(lens.fov).toBe(firstPersonSettings.fov);
    setFollowView(world, camera, 'third');
    follow.update(FRAME);
    expect(lens.fov).toBe(30);
    setFollowView(world, camera, 'first');
    follow.update(FRAME);
    CameraModeManager.switchToOrbitMode(camera);
    follow.update(FRAME);
    expect(lens.fov).toBe(30);
  });

  it('does not change view while a skill camera has it', () => {
    const skills = world.createComponent(SkillCameraComponent, {
      bySkill: new Map(),
      mount: { node: 0, local: new Float32Array(16) },
    }) as SkillCameraComponent;
    character.addComponent(skills);
    skills.playing = {} as PlayingSkillCamera;
    expect(setFollowView(world, camera, 'first')).toBe(false);
  });

  it('leaves out the head only while the camera is inside it', () => {
    follow.update(FRAME);
    expect(headAround(character, firstPersonCamera(world))).toBeUndefined();
    setFollowView(world, camera, 'first');
    follow.update(FRAME);
    expect([...headAround(character, firstPersonCamera(world))!]).toEqual([3]);
    expect(headAround(character, vec3.fromValues(10, 3.1, 2))).toBeUndefined();
  });

  it('turns the view with the head of a character no one steers, and looks no further round', () => {
    character.removeComponent(PlayerControlComponent.componentName);
    setFollowView(world, camera, 'first');
    const state = camera
      .getComponent<CameraControlComponent>(CameraControlComponent.componentName)
      .getFollowState()!;
    follow.update(FRAME);
    // The head faces +Z: the yaw of a camera behind it
    expect(Math.abs(state.yaw)).toBeCloseTo(Math.PI, 4);
    state.yaw = 0.5;
    follow.update(FRAME);
    expect(state.yaw).toBeCloseTo(Math.PI - NECK_TURN, 4);
    body.setRotation([0, Math.PI / 2, 0]);
    for (let i = 0; i < 120; i++) follow.update(FRAME);
    // Carried a quarter turn round with the body
    expect(Math.cos(state.yaw - ((3 * Math.PI) / 2 - NECK_TURN))).toBeCloseTo(1, 4);
  });
});
