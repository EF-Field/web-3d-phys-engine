import { beforeEach, describe, expect, it } from 'vitest';
import { Input3DComponent } from '../../../components/interaction/Input3DComponent';
import { LocomotionAnimComponent } from '../../../components/movement/LocomotionAnimComponent';
import { MoveIntentComponent } from '../../../components/movement/MoveIntentComponent';
import { PlayerControlComponent } from '../../../components/movement/PlayerControlComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { EyesComponent } from '../../../components/rendering/EyesComponent';
import { AnimGraphComponent } from '../../../components/rendering/AnimGraphComponent';
import { ActiveCameraTag } from '../../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../../components/rendering/camera/Camera3DComponent';
import type { AnimGraphInstance } from '@animation/graph/program';
import { World } from '../../../core/ecs/World';
import { CameraModeManager } from '../../rendering/CameraModeManager';
import { setFollowView } from '../../rendering/firstPerson';
import { PlayerControlSystem } from '../PlayerControlSystem';

describe('PlayerControlSystem', () => {
  let world: World;
  let keys: Input3DComponent;
  let intent: MoveIntentComponent;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new PlayerControlSystem());
    const camera = world.createEntity('camera');
    keys = world.createComponent(Input3DComponent, {}) as Input3DComponent;
    // The constructor takes no target: the view looks along +z once set
    const view = world.createComponent(Camera3DComponent, {}) as Camera3DComponent;
    view.setTarget([0, 0, 1]);
    for (const component of [
      view,
      world.createComponent(Transform3DComponent, { position: [0, 0, 0] }),
      world.createComponent(ActiveCameraTag, {}),
      keys,
    ]) {
      camera.addComponent(component);
    }
    world.addEntity(camera);
    const character = world.createEntity('object');
    intent = world.createComponent(MoveIntentComponent, {}) as MoveIntentComponent;
    character.addComponent(world.createComponent(PlayerControlComponent, {}));
    character.addComponent(intent);
    world.addEntity(character);
  });

  it('asks a dodge for a Shift press let go before the frame saw it held', async () => {
    keys.setState({ forward: true });
    await world.updateRender(1 / 60);
    keys.addPress('sprint');
    await world.updateRender(1 / 60);
    expect(intent.dodge).toBe(true);
    expect(intent.gait).toBe('run');
  });

  it('asks once per press, and sprints while Shift is held', async () => {
    keys.setState({ forward: true, sprint: true });
    keys.addPress('sprint');
    await world.updateRender(1 / 60);
    expect(intent.dodge).toBe(true);
    expect(intent.gait).toBe('sprint');
    intent.dodge = false;
    await world.updateRender(1 / 60);
    expect(intent.dodge).toBe(false);
    expect(intent.gait).toBe('sprint');
  });

  it('toggles walking with a press of the walk key', async () => {
    keys.setState({ forward: true });
    await world.updateRender(1 / 60);
    expect(intent.gait).toBe('run');
    keys.addPress('walk');
    await world.updateRender(1 / 60);
    expect(intent.gait).toBe('walk');
    await world.updateRender(1 / 60);
    expect(intent.gait).toBe('walk');
    keys.addPress('walk');
    await world.updateRender(1 / 60);
    expect(intent.gait).toBe('run');
  });

  it('aims strikes where the eyes look in first person, and only then', async () => {
    const [character] = world.getEntitiesWithComponents([PlayerControlComponent]);
    character.addComponent(
      world.createComponent(EyesComponent, { node: 0, point: [0, 0, 0], head: new Set<number>() }),
    );
    const [camera] = world.getEntitiesWithComponents([ActiveCameraTag]);
    CameraModeManager.switchToFollowMode(
      world,
      camera,
      { target: character.id },
      { yaw: Math.PI / 2, pitch: 0 },
    );
    await world.updateRender(1 / 60);
    expect(intent.aim).toEqual([0, 0]);
    setFollowView(world, camera, 'first');
    await world.updateRender(1 / 60);
    expect(intent.aim).toEqual([-1, expect.closeTo(0, 6)]);
    // Standing, the body turns on the spot after the eyes
    expect(intent.face).toEqual([...intent.aim]);
  });

  it('drops the presses made while no one is controlled', async () => {
    world.removeEntity(world.getEntitiesWithComponents([PlayerControlComponent])[0]);
    keys.addPress('click');
    await world.updateRender(1 / 60);
    const character = world.createEntity('object');
    character.addComponent(world.createComponent(PlayerControlComponent, {}));
    character.addComponent(intent);
    world.addEntity(character);
    await world.updateRender(1 / 60);
    expect(intent.attack).toBe(false);
  });

  it('asks to leave a held state for a direction held through its start, once it lets go', async () => {
    const [character] = world.getEntitiesWithComponents([PlayerControlComponent]);
    const machine = { current: 'skill', elapsed: 0 };
    const anim = new AnimGraphComponent({});
    anim.graph = { machine } as unknown as AnimGraphInstance;
    character.addComponent(anim);
    character.addComponent(new LocomotionAnimComponent({ params: {}, holds: { skill: 1 } }));
    keys.setState({ forward: true });
    keys.addPress('forward');
    // Past the tap window: the direction is a move
    await world.updateRender(0.2);
    await world.updateRender(1 / 60);
    expect(intent.steer).toBe(false);
    expect(intent.direction).toEqual([0, 0]);
    machine.elapsed = 1;
    await world.updateRender(1 / 60);
    expect(intent.steer).toBe(true);
  });

  it('asks nothing for a direction held into a state that holds no one', async () => {
    const [character] = world.getEntitiesWithComponents([PlayerControlComponent]);
    const anim = new AnimGraphComponent({});
    anim.graph = { machine: { current: 'attack', elapsed: 5 } } as unknown as AnimGraphInstance;
    character.addComponent(anim);
    character.addComponent(new LocomotionAnimComponent({ params: {}, holds: { skill: 1 } }));
    keys.setState({ forward: true });
    await world.updateRender(0.2);
    await world.updateRender(1 / 60);
    expect(intent.direction).not.toEqual([0, 0]);
    expect(intent.steer).toBe(false);
  });

  it('attacks on while the left button is held with the cursor locked, but not with it free', async () => {
    keys.setState({ mouseButtons: new Set([0]) });
    await world.updateRender(1 / 60);
    expect(intent.attack).toBe(false);
    keys.setState({ isMouseLocked: true });
    await world.updateRender(1 / 60);
    expect(intent.attack).toBe(true);
    intent.attack = false;
    await world.updateRender(1 / 60);
    expect(intent.attack).toBe(true);
    keys.setState({ mouseButtons: new Set() });
    intent.attack = false;
    await world.updateRender(1 / 60);
    expect(intent.attack).toBe(false);
  });
});
