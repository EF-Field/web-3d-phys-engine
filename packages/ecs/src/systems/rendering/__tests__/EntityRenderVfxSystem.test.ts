import type { GLTFModel } from '@renderer/assets/GltfModel';
import type { FamilyMaterialDescriptor } from '@renderer/material/types';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import { mat4 } from 'gl-matrix';
import { beforeEach, describe, expect, it } from 'vitest';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { Mesh3DComponent } from '../../../components/physics/mesh/Mesh3DComponent';
import { EntityRenderVfxComponent } from '../../../components/rendering/EntityRenderVfxComponent';
import { World } from '../../../core/ecs/World';
import {
  EntityRenderVfxSystem,
  instanceEntityVfx,
  rendererMaskSelects,
} from '../EntityRenderVfxSystem';
import { additive, dissolve } from '../entityVfx/__tests__/fixtures';

const ASSET = 'entity_vfx_test_weapon';
// EntityVFXRendererMask.AllWithoutAlphaQuad and the AlphaQuadAvoidAddMaterial type it leaves out
const ALL_WITHOUT_ALPHA_QUAD = -67108865;
const ALPHA_QUAD = 26;

describe('rendererMaskSelects', () => {
  it('selects every type for All, and the types whose bit is set otherwise', () => {
    expect(rendererMaskSelects(-1, ALPHA_QUAD)).toBe(true);
    expect(rendererMaskSelects(ALL_WITHOUT_ALPHA_QUAD, 0)).toBe(true);
    expect(rendererMaskSelects(ALL_WITHOUT_ALPHA_QUAD, ALPHA_QUAD)).toBe(false);
    expect(rendererMaskSelects(2, 0)).toBe(false);
  });
});

describe('EntityRenderVfxSystem', () => {
  let world: World;
  let vfx: EntityRenderVfxComponent;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new EntityRenderVfxSystem());

    // Two instances of a 2 m tall mesh, the second 10 m up
    const primitive = { geometry: { bounds: { min: [-1, 0, -1], max: [1, 2, 1] } }, material: {} };
    const model = {
      meshes: [{ name: 'S_wpn', primitives: [primitive] }],
      instances: [
        { meshIndex: 0, node: 0, worldMatrix: mat4.create() },
        { meshIndex: 0, node: 1, worldMatrix: mat4.fromTranslation(mat4.create(), [0, 10, 0]) },
      ],
      nodes: [],
      animations: [],
    } as unknown as GLTFModel;
    assetRegistry.register<'gltf'>(ASSET, model as never, {
      type: 'gltf',
      memorySize: 1,
      dependencies: [],
    });

    const weapon = world.createEntity('object');
    weapon.addComponent(
      world.createComponent(Mesh3DComponent, {
        descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId: ASSET },
      }),
    );
    weapon.addComponent(world.createComponent(Transform3DComponent, { position: [0, 0, 0] }));
    vfx = world.createComponent(EntityRenderVfxComponent, {}) as EntityRenderVfxComponent;
    vfx.register({ effect: dissolve() });
    vfx.register({
      effect: additive(),
      overlay: { materialKey: 'hgrp_overlay_M_overlay', material: {} as FamilyMaterialDescriptor },
    });
    vfx.rendererTypes = [0, ALPHA_QUAD];
    weapon.addComponent(vfx);
    world.addEntity(weapon);
  });

  it('evaluates the playing effects on the free clock against the renderers they select', async () => {
    vfx.play('appear', 0);
    vfx.play('overlay', 0);
    await world.updateRender(0.3);

    expect(vfx.time).toBeCloseTo(0.3);
    expect(vfx.contributions.map((c) => c.name)).toEqual(['appear', 'overlay']);
    // Both instances' bounds: 0 m to 12 m, half way through the start
    expect(vfx.contributions[0].override!.floats._CutOffPosY).toBeCloseTo(6);

    const normal = instanceEntityVfx(vfx, 0)!;
    expect(normal.override!.keywords).toEqual(['VFX_CHARACTER_DISSOLVE']);
    expect(normal.overlays.map((o) => o.materialKey)).toEqual(['hgrp_overlay_M_overlay']);
    expect(normal.overlays[0].override.floats._TintColorAlpha).toBeCloseTo(0.3 / 0.72);

    // The alpha quad gets the dissolve but not the overlay
    const alphaQuad = instanceEntityVfx(vfx, 1)!;
    expect(alphaQuad.override).toBeDefined();
    expect(alphaQuad.overlays).toEqual([]);
  });

  it('drops the effects once stopped, and a call drops the calls logged after it', async () => {
    vfx.play('appear', 0);
    vfx.stop('appear', 5);
    // Written at 0.1: the stop at 5 is a future the clock ran back from
    vfx.play('overlay', 0.1);
    expect(vfx.events.map((e) => e.kind)).toEqual(['play', 'play']);

    await world.updateRender(1);
    expect(vfx.contributions.map((c) => c.name)).toEqual(['appear']);
    vfx.stop('appear');
    await world.updateRender(0.1);
    expect(vfx.contributions).toEqual([]);
    expect(instanceEntityVfx(vfx, 0)).toBeUndefined();
  });

  it("runs each helper's calls on its own renderers, the timeline's with the log's", async () => {
    // The second instance belongs to a prop's helper, keyed by its root node
    vfx.instanceHelpers = [-1, 1];
    vfx.rendererTypes = [0, 0];
    vfx.play('appear', 0);
    vfx.timeline.push({
      kind: 'play',
      name: 'appear',
      at: 0.1,
      helper: 1,
      force: false,
      owner: 'effect',
    });
    await world.updateRender(0.3);

    expect(vfx.contributions.map((c) => [c.name, c.helper])).toEqual([
      ['appear', -1],
      ['appear', 1],
    ]);
    // Each cutoff spans its own helper's renderers: 0 m to 2 m, and 10 m to 12 m
    expect(vfx.contributions[0].override!.floats._CutOffPosY).toBeCloseTo(1);
    expect(vfx.contributions[1].override!.floats._CutOffPosY).toBeCloseTo(10 + (0.2 / 0.6) * 2);
    expect(instanceEntityVfx(vfx, 0)!.override!.floats._CutOffPosY).toBeCloseTo(1);
    expect(instanceEntityVfx(vfx, 1)!.override!.floats._CutOffPosY).toBeCloseTo(
      vfx.contributions[1].override!.floats._CutOffPosY,
    );
  });

  it('hides the effects below the priority filter', async () => {
    vfx.priorityFilter = 1;
    vfx.play('appear', 0);
    await world.updateRender(0.1);
    expect(vfx.contributions).toEqual([]);
  });
});
