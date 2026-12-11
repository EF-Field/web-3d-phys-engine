import type { GLTFModel } from '@renderer/assets/GltfModel';
import type { FamilyMaterialDescriptor } from '@renderer/material/types';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import { mat4 } from 'gl-matrix';
import { beforeEach, describe, expect, it } from 'vitest';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { Mesh3DComponent } from '../../../components/physics/mesh/Mesh3DComponent';
import { AfterImageGhostComponent } from '../../../components/rendering/AfterImageGhostComponent';
import { EntityRenderVfxComponent } from '../../../components/rendering/EntityRenderVfxComponent';
import { MeshRenderComponent } from '../../../components/rendering/render/MeshRenderComponent';
import { World } from '../../../core/ecs/World';
import {
  EntityRenderVfxSystem,
  entityVfxPreload,
  instanceEntityVfx,
  rendererMaskSelects,
} from '../EntityRenderVfxSystem';
import type { EntityVfxAfterImage } from '@renderer/assets/vfx/entityTypes';
import { additive, dissolve, ramp } from '../entityVfx/__tests__/fixtures';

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

  it('spawns depth-only, main, and outline ghost layers and preloads all three materials', async () => {
    const afterImg: EntityVfxAfterImage = {
      kind: 'afterImage',
      name: 'ghost_layers',
      priority: 0,
      rendererMask: -1,
      useScaledTime: false,
      loop: false,
      duration: 1,
      useLoopCurve: false,
      loopDuration: 0,
      useEndCurve: false,
      endDuration: 0,
      cutoff: null,
      unsupported: [],
      timeMode: 1,
      timeInterval: 0.1,
      timeBurst: [0.05],
      lifeTime: 1,
      preset: 'ghost.preset.json',
      material: 'M_ghost',
      depthOnlyMaterial: 'M_depth',
      materialOutline: 'M_outline',
      opacity: ramp,
      opacityCurveOutline: ramp,
      dissolve: { kind: 'const', value: 0 },
      custom: [],
    };
    const matDepth = { materialKey: 'mat_depth', material: {} as FamilyMaterialDescriptor };
    const matMain = { materialKey: 'mat_main', material: {} as FamilyMaterialDescriptor };
    const matOutline = { materialKey: 'mat_outline', material: {} as FamilyMaterialDescriptor };
    vfx.register({
      effect: afterImg,
      capture: matMain,
      captureDepthOnly: matDepth,
      captureOutline: matOutline,
    } as unknown as Parameters<EntityRenderVfxComponent['register']>[0]);

    expect(entityVfxPreload(vfx).ghostMaterials).toEqual([matMain, matDepth, matOutline]);

    vfx.play('ghost_layers', 0);
    await world.updateRender(0.5);

    const ghosts = world
      .getEntitiesWithComponents([AfterImageGhostComponent])
      .map((entity) => ({
        ghost: entity.getComponent<AfterImageGhostComponent>(
          AfterImageGhostComponent.componentName,
        ),
        render: entity.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName),
      }))
      .sort((a, b) => a.render.renderOrder - b.render.renderOrder);

    expect(ghosts).toHaveLength(3);
    expect(ghosts.map((g) => g.ghost.materialKey)).toEqual(['mat_depth', 'mat_main', 'mat_outline']);
    expect(ghosts.map((g) => g.render.renderOrder)).toEqual([-1, 0, 1]);
    expect(ghosts[0].ghost.override).toBeUndefined();
    expect(ghosts[1].ghost.override?.floats._TintColorAlpha).toBeCloseTo(0.45);
    expect(ghosts[2].ghost.override?.floats._TintColorAlpha).toBeCloseTo(0.45);
  });

  it('propagates stopShadowCasting as suppressShadow on dissolve contributions', async () => {
    vfx.register({
      effect: dissolve({ name: 'stealth_dissolve', stopShadowCasting: true }),
    });
    vfx.register({
      effect: dissolve({ name: 'legacy_stealth', unsupported: ['stopShadowCasting'] }),
    });

    vfx.play('stealth_dissolve', 0);
    await world.updateRender(0.1);
    expect(instanceEntityVfx(vfx, 0)?.suppressShadow).toBe(true);

    vfx.stop('stealth_dissolve', 0.1, true);
    vfx.play('legacy_stealth', 0.1);
    await world.updateRender(0.1);
    expect(instanceEntityVfx(vfx, 0)?.suppressShadow).toBe(true);
  });

  it('honors enableVertColorIfMeshHasVFXVertColor when the mesh carries vertex colors', async () => {
    const coloredAsset = 'entity_vfx_colored_mesh';
    const coloredModel = {
      meshes: [
        {
          name: 'S_colored',
          primitives: [
            {
              geometry: {
                bounds: { min: [-1, 0, -1], max: [1, 2, 1] },
                vertexAttributes: 0x01 | 0x08,
              },
              material: {},
            },
          ],
        },
      ],
      instances: [{ meshIndex: 0, node: 0, worldMatrix: mat4.create() }],
      nodes: [],
      animations: [],
    } as unknown as GLTFModel;
    assetRegistry.register<'gltf'>(coloredAsset, coloredModel as never, {
      type: 'gltf',
      memorySize: 1,
      dependencies: [],
    });

    const host = world.createEntity('object');
    host.addComponent(
      world.createComponent(Mesh3DComponent, {
        descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId: coloredAsset },
      }),
    );
    host.addComponent(world.createComponent(Transform3DComponent, { position: [0, 0, 0] }));
    const hostVfx = world.createComponent(EntityRenderVfxComponent, {}) as EntityRenderVfxComponent;
    hostVfx.register({
      effect: additive({
        name: 'mesh_vc_overlay',
        useStartCurve: false,
        vertColorFromPreset: false,
        enableVertColorIfMeshHasVFXVertColor: true,
      }),
      overlay: { materialKey: 'hgrp_overlay_vc', material: {} as FamilyMaterialDescriptor },
    });
    host.addComponent(hostVfx);
    world.addEntity(host);

    hostVfx.play('mesh_vc_overlay', 0);
    await world.updateRender(0.1);
    const out = instanceEntityVfx(hostVfx, 0)!;
    expect(out.overlays).toHaveLength(1);
    expect(out.overlays[0].override.floats).toEqual({
      _DisableParticleInstanceColor: 1,
      _DisableVertColor: 0,
    });
  });

  it('scales useScaledTime=true effects and leaves useScaledTime=false unscaled', async () => {
    vfx.register({
      effect: dissolve({ name: 'scaled_fx', useScaledTime: true, duration: 1, loop: false }),
    });
    vfx.register({
      effect: additive({
        name: 'unscaled_fx',
        useScaledTime: false,
        duration: 1,
        loop: false,
      }),
      overlay: { materialKey: 'hgrp_overlay_unscaled', material: {} as FamilyMaterialDescriptor },
    });

    world.setTimeScale(0.5);
    vfx.timeScale = 0.5;
    vfx.play('scaled_fx', 0);
    vfx.play('unscaled_fx', 0);

    // Frame delta 0.4s -> world scaled delta 0.2s -> host vfx scaled delta 0.1s; unscaled delta 0.4s
    await world.updateRender(0.4);
    const out = instanceEntityVfx(vfx, 0)!;
    expect(vfx.time).toBeCloseTo(0.1);
    expect(vfx.unscaledTime).toBeCloseTo(0.4);
    expect(out.override!.floats._CutOffPosY).toBeCloseTo(1.2); // 0.1 / 1.0 * 12m
    expect(out.overlays[0].override.floats._TintColorAlpha).toBeCloseTo(0.4); // 0.4 / 1.0
  });
});
