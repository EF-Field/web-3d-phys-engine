import type { GLTFModel } from '@renderer/assets/GltfModel';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import { beforeEach, describe, expect, it } from 'vitest';
import { Mesh3DComponent } from '../../../components/physics/mesh/Mesh3DComponent';
import { AnimGraphComponent } from '../../../components/rendering/AnimGraphComponent';
import { EntityRenderVfxComponent } from '../../../components/rendering/EntityRenderVfxComponent';
import { ParameterToggleComponent } from '../../../components/rendering/ParameterToggleComponent';
import { SkeletonComponent } from '../../../components/rendering/SkeletonComponent';
import { SocketComponent } from '../../../components/rendering/SocketComponent';
import { MeshRenderComponent } from '../../../components/rendering/render/MeshRenderComponent';
import { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import { ParameterToggleSystem } from '../ParameterToggleSystem';

const ASSET = 'parameter_toggle_driver';
const HIDE = 7;

// The parameter holds 1 until 1 s, then 0: the prop is wanted from 1 s on
const hide = {
  input: new Float32Array([0, 0.999, 1, 2]),
  output: new Float32Array([1, 1, 0, 0]),
  interpolation: 'LINEAR',
};
const model = {
  nodes: [],
  roots: [],
  instances: [],
  meshes: [],
  skins: [],
  animations: [
    {
      name: 'ui_draw',
      duration: 2,
      channels: [],
      samplers: [hide],
      parameters: [{ hash: HIDE, sampler: hide }],
    },
    {
      name: 'battle_idle',
      duration: 2,
      channels: [],
      samplers: [],
      parameters: [],
      tags: new Set(['battle']),
    },
  ],
} as unknown as GLTFModel;

describe('ParameterToggleSystem', () => {
  let world: World;
  let playback: AnimGraphComponent;
  let prop: Entity;
  let vfx: EntityRenderVfxComponent;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new ParameterToggleSystem());
    assetRegistry.register<'gltf'>(ASSET, model as never, {
      type: 'gltf',
      memorySize: 1,
      dependencies: [],
    });

    const driver = world.createEntity('object');
    driver.addComponent(
      world.createComponent(Mesh3DComponent, {
        descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId: ASSET },
      }),
    );
    const skeleton = world.createComponent(SkeletonComponent, {}) as SkeletonComponent;
    // Posed: the prop has somewhere to stand
    skeleton.worldMatrices = new Float32Array(16);
    driver.addComponent(skeleton);
    playback = world.createComponent(AnimGraphComponent, {}) as AnimGraphComponent;
    driver.addComponent(playback);
    world.addEntity(driver);

    prop = world.createEntity('object');
    prop.addComponent(world.createComponent(MeshRenderComponent, { visible: false }));
    const toggle = world.createComponent(ParameterToggleComponent, {
      driver: driver.id,
      parameter: HIDE,
      shownAtMost: 0.01,
      shownUndrivenIn: ['battle'],
    }) as ParameterToggleComponent;
    toggle.appear = ['appear_fx'];
    toggle.disappear = ['disappear_fx'];
    prop.addComponent(toggle);
    vfx = world.createComponent(EntityRenderVfxComponent, {}) as EntityRenderVfxComponent;
    prop.addComponent(vfx);
    world.addEntity(prop);
  });

  // The driver's state playing clip `index`, held at its end, its clock at `elapsed`
  const play = (index: number, elapsed: number) => {
    const clip = model.animations![index];
    playback.current = {
      clip,
      time: Math.min(elapsed, clip.duration),
      elapsed,
      loop: false,
      speed: 1,
      state: undefined,
    };
  };

  const visible = () =>
    prop.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName).visible;

  it('shows the prop when the parameter falls and plays its appear effect then', async () => {
    play(0, 0.5);
    await world.updateRender(1 / 60);
    expect(visible()).toBe(false);

    play(0, 1.5);
    await world.updateRender(1 / 60);
    expect(visible()).toBe(true);
    const plays = vfx.events.filter((event) => event.kind === 'play');
    expect(plays.map((event) => event.name)).toEqual(['appear_fx']);
    expect(plays[0].at).toBeCloseTo(1, 1);
    expect(vfx.elapsed).toBeCloseTo(1.5, 1);
  });

  it('follows the owner switch and the undriven rule of the clip', async () => {
    play(1, 0);
    await world.updateRender(1 / 60);
    expect(visible()).toBe(true);

    prop.getComponent<ParameterToggleComponent>(ParameterToggleComponent.componentName).enabled =
      false;
    await world.updateRender(1 / 60);
    expect(visible()).toBe(false);
  });

  it('rests at its stow place while it does not show, but for the clips it is absent in', async () => {
    const socket = world.createComponent(SocketComponent, {
      host: playback.entity!.id,
      local: new Float32Array(16),
      stow: { node: 0, local: new Float32Array(16) },
    }) as SocketComponent;
    prop.addComponent(socket);
    const toggle = prop.getComponent<ParameterToggleComponent>(
      ParameterToggleComponent.componentName,
    );
    toggle.shownUndrivenIn = [];
    play(1, 0);
    await world.updateRender(1 / 60);
    expect([visible(), socket.stowed]).toEqual([true, true]);

    toggle.absentIn = ['battle'];
    await world.updateRender(1 / 60);
    expect([visible(), socket.stowed]).toEqual([false, false]);
  });
});
