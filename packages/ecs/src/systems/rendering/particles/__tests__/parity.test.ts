import {
  Camera3DComponent,
  ActiveCameraTag,
  Transform3DComponent,
  ParticleEffectComponent,
  ParticleRenderComponent,
  EntityRenderVfxComponent,
  SkeletonComponent,
  VisibilityParentComponent,
  Mesh3DComponent,
  MeshRenderComponent,
  EffectMeshComponent,
  ClothComponent,
  WindComponent,
} from '../../../../components';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import { World } from '../../../../core/ecs/World';
import type { ParticleEffectResources } from '@renderer/assets/vfx/resources';
import type { VfxEffect, VfxTrailRenderer, VfxTrails } from '@renderer/assets/vfx/types';
import {
  noScreenEffects,
  PARTICLE_INSTANCE,
  PARTICLE_INSTANCE_FLOATS,
  TRAIL_SEGMENT,
} from '@renderer/frame/types';
import { mat4 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { ClothSystem } from '../../../animation/ClothSystem';
import { EffectMeshSystem } from '../../EffectMeshSystem';
import { ParticleSimulationSystem } from '../../ParticleSimulationSystem';
import { evalGradient } from '../curves';
import { ParticleEffectSimulation } from '../ParticleEffectSimulation';
import { ParticleRandom, PARTICLE_RANDOMS, Salt } from '../random';
import { resolveShape, sampleShape } from '../shape';
import { TrailRendererSimulation } from '../trailRenderer';
import { effect, IDENTITY, run, simulate, system } from './fixtures';

const c = (value: number) => ({ kind: 'const' as const, value });

function makeEffectWithResources(
  sysOverrides: Partial<ReturnType<typeof system>>[],
  resources: ParticleEffectResources = {
    materials: { fx: { materialKey: 'fx', material: { type: 'unlit' } as never } },
  },
  mutate?: (fx: VfxEffect) => void,
): { fx: VfxEffect; sim: ParticleEffectSimulation } {
  const fx = effect(...sysOverrides.map((o) => system(o)));
  mutate?.(fx);
  return { fx, sim: new ParticleEffectSimulation(fx, resources, 'test', 1) };
}

describe('VFX particle, trail, force-field, volume, and simulation parity', () => {
  it('propagates renderer metadata cleanly without double-scaling sortingFudge', () => {
    const fx = effect(
      system({
        renderer: {
          ...system().renderer,
          sortingLayer: 3,
          rendererPriority: 12,
          cameraVelocityScale: 0.4,
          minParticleSize: 0.05,
          maxParticleSize: 2.5,
          sortingFudge: 1.5,
        },
      }),
    );
    const sim = simulate(fx);
    sim.advance(0.1, IDENTITY, undefined, undefined, 2);
    sim.write(undefined);
    const b = sim.batches[0];
    expect(b.sortingLayer).toBe(3);
    expect(b.rendererPriority).toBe(12);
    expect(b.cameraVelocityScale).toBe(0.4);
    expect(b.minParticleSize).toBe(0.05);
    expect(b.maxParticleSize).toBe(2.5);
    // Raw metres retained because DrawListBuilder multiplies by worldUnitsPerMetre once
    expect(b.sortingFudge).toBe(1.5);
  });

  it('forwards cameraForward lens for ByDepth sorting in ParticleSimulationSystem', () => {
    (World as unknown as { instance: World | null }).instance = null;
    const world = new World();
    const camEntity = world.createEntity('object');
    camEntity.addComponent(world.createComponent(Transform3DComponent, { position: [0, 0, 10] }));
    camEntity.addComponent(
      world.createComponent(Camera3DComponent, {
        fov: 60,
        aspectRatio: 16 / 9,
        target: [0, 0, 0],
      }),
    );
    camEntity.addComponent(world.createComponent(ActiveCameraTag, undefined as never));
    world.addEntity(camEntity);

    const resources: ParticleEffectResources = {
      materials: { fx: { materialKey: 'fx', material: { materialType: 'normal' } as never } },
    };
    const two = effect(
      system({
        simulationSpace: 'world',
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [
            { time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 },
            { time: 0.12, count: c(1), cycles: 1, interval: 1, probability: 1 },
          ],
        },
        renderer: { ...system().renderer, sortMode: 'distance' },
      }),
    );
    const e1 = world.createEntity('effect');
    const t1 = world.createComponent(Transform3DComponent, {
      position: [0, 0, 0],
    }) as Transform3DComponent;
    e1.addComponent(t1);
    e1.addComponent(
      world.createComponent(ParticleEffectComponent, {
        effect: two,
        resources,
        clock: { kind: 'free' },
      }),
    );
    e1.addComponent(world.createComponent(ParticleRenderComponent, undefined as never));
    world.addEntity(e1);

    const pSys = new ParticleSimulationSystem();
    world.addSystem(pSys);
    pSys.update(0.05);
    // Move emitter to (20,0,5) and advance past burst 1 (0.12) while stationary at (20,0,5)
    t1.position[0] = 20;
    t1.position[1] = 0;
    t1.position[2] = 5;
    pSys.update(0.05); // t=0.10: lastRoot is now (20,0,5)
    pSys.update(0.05); // t=0.15: burst 1 spawns at (20,0,5) -> viewZ=5, radial=20.6
    const render = e1.getComponent<ParticleRenderComponent>(ParticleRenderComponent.componentName);
    const inst = render.batches[0].instances;
    expect(render.batches[0].count).toBe(2);
    // Back-to-front by view-Z draws (0,0,0) first and (20,0,5) second
    expect(inst[PARTICLE_INSTANCE.position]).toBeCloseTo(0, 4);
    expect(inst[PARTICLE_INSTANCE_FLOATS + PARTICLE_INSTANCE.position]).toBeCloseTo(20, 4);
  });

  it('applies full signed 3-axis scale and computes hasOddFlip', () => {
    const fx = effect(
      system({
        simulationSpace: 'world',
        scalingMode: 'hierarchy',
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
        startSize: { separate: false, x: c(2) },
      }),
      system({
        simulationSpace: 'local',
        scalingMode: 'local',
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
        startSize: { separate: false, x: c(2) },
      }),
      system({
        simulationSpace: 'local',
        scalingMode: 'shape',
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
        startSize: { separate: false, x: c(2) },
      }),
    );
    const sim = simulate(fx);
    const scaledRoot = mat4.fromScaling(mat4.create(), [-1, 2, 3]);
    run(sim, 0.05, 60, scaledRoot);
    // Change root afterward: world-space hierarchy keeps birth scale [-1,2,3]; positive root clears hasOddFlip
    const otherRoot = mat4.fromScaling(mat4.create(), [4, 5, 6]);
    sim.advance(0.1, otherRoot, undefined);
    sim.write(undefined);

    const b0 = sim.batches[0];
    expect(b0.instances[PARTICLE_INSTANCE.size]).toBeCloseTo(-2, 4);
    expect(b0.instances[PARTICLE_INSTANCE.size + 1]).toBeCloseTo(4, 4);
    expect(b0.instances[PARTICLE_INSTANCE.size + 2]).toBeCloseTo(6, 4);
    expect(b0.hasOddFlip).toBe(false);

    // Negative determinant root -> hasOddFlip = true
    sim.advance(0.15, scaledRoot, undefined);
    sim.write(undefined);
    expect(sim.batches[0].hasOddFlip).toBe(true);
    expect(sim.batches[1].instances[PARTICLE_INSTANCE.size]).toBeCloseTo(2, 4);
    expect(sim.batches[2].instances[PARTICLE_INSTANCE.size]).toBeCloseTo(2, 4);
  });

  it('partitions multi-mesh particles by weight and maps meshIndex to singleRow sheet', () => {
    const geomA = {
      vertices: new Float32Array(0),
      indices: new Uint16Array(0),
      vertexCount: 0,
      bounds: { min: [0, 0, 0], max: [0, 0, 0] },
    };
    const geomB = { ...geomA };
    const resources: ParticleEffectResources = {
      materials: { fx: { materialKey: 'fx', material: { materialType: 'normal' } as never } },
      meshes: {
        'a.glb': [{ geometryId: 'geo:a', geometry: geomA as never }],
        'b.glb': [{ geometryId: 'geo:b', geometry: geomB as never }],
      },
    };
    const fx = effect(
      system({
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(100), cycles: 1, interval: 1, probability: 1 }],
        },
        textureSheet: {
          tilesX: 2,
          tilesY: 2,
          mode: 'singleRow',
          rowMode: 'meshIndex',
          row: 0,
          frameOverTime: c(0),
          startFrame: c(0),
          cycles: 1,
        },
        renderer: {
          ...system().renderer,
          mode: 'mesh',
          mesh: 'a.glb',
          meshes: [
            { mesh: 'a.glb', weight: 1 },
            { mesh: 'b.glb', weight: 3 },
          ],
        },
      }),
    );
    const sim = run(new ParticleEffectSimulation(fx, resources, 'mm', 1), 0.1, 60);
    expect(sim.batches.length).toBe(2);
    const bA = sim.batches[0];
    const bB = sim.batches[1];
    expect(bA.meshGeometryId).toBe('geo:a');
    expect(bB.meshGeometryId).toBe('geo:b');
    expect(bA.count + bB.count).toBe(100);
    expect(bA.count).toBeGreaterThan(10);
    expect(bB.count).toBeGreaterThan(bA.count * 2);
    // Mesh A gets row 0 (frame 0); mesh B gets row 1 (frame tilesX = 2)
    expect(bA.instances[PARTICLE_INSTANCE.frame]).toBeCloseTo(0, 5);
    expect(bB.instances[PARTICLE_INSTANCE.frame]).toBeCloseTo(2, 5);
  });

  it('matches VFXTrailRenderer intervals, ModifyLastPoint, world revertU, duration===0, enabled, recordFirstFramePosition, and useUV2', () => {
    const baseTrail = (over: Partial<VfxTrailRenderer> = {}): VfxTrailRenderer => ({
      node: 0,
      material: 'fx',
      delay: 0,
      duration: 100,
      timeLength: 10,
      timeLengthOverLife: c(1),
      maxDistance: 100,
      width: c(1),
      color: { kind: 'color', color: [1, 1, 1, 1] },
      textureMode: 'tile',
      stretchUVByDistance: false,
      revertTextureU: true,
      smoothTail: false,
      sortingOrder: 0,
      ...over,
    });

    // Sub-threshold 60Hz frames modify last point without losing tail anchor, and revertU keeps cumulative world pt.distance
    const sim = new TrailRendererSimulation(baseTrail({ timeLength: 0.5 }));
    for (let i = 0; i <= 60; i++) {
      const t = i / 60;
      sim.step(t, mat4.fromTranslation(mat4.create(), [t, 0, 0]), true);
    }
    const out = sim.write(1, mat4.fromTranslation(mat4.create(), [1, 0, 0]));
    // First 0.5s expired -> oldest kept point starts near world distance ~0.5 (not reset to 0!)
    expect(out[TRAIL_SEGMENT.startU]).toBeGreaterThan(0.45);
    expect(out[TRAIL_SEGMENT.startU]).toBeLessThan(0.65);

    // duration === 0 does not divide by zero -> NaN
    const zeroDur = new TrailRendererSimulation(baseTrail({ duration: 0, timeLength: 1 }));
    zeroDur.step(0, mat4.fromTranslation(mat4.create(), [0, 0, 0]), true);
    const zOut = zeroDur.write(0.1, mat4.fromTranslation(mat4.create(), [0.5, 0, 0]));
    expect(Number.isNaN(zOut[TRAIL_SEGMENT.startU])).toBe(false);

    // enabled === false draws nothing
    const dis = new TrailRendererSimulation(baseTrail({ enabled: false }));
    dis.step(0, IDENTITY, true);
    dis.step(0.2, mat4.fromTranslation(mat4.create(), [1, 0, 0]), true);
    dis.write(0.2, undefined);
    expect(dis.count).toBe(0);

    // recordFirstFramePosition === false skips frame 0
    const skipFirst = new TrailRendererSimulation(baseTrail({ recordFirstFramePosition: false }));
    skipFirst.step(0, mat4.fromTranslation(mat4.create(), [0, 0, 0]), true);
    skipFirst.step(0.1, mat4.fromTranslation(mat4.create(), [1, 0, 0]), true);
    skipFirst.step(0.2, mat4.fromTranslation(mat4.create(), [2, 0, 0]), true);
    const sOut = skipFirst.write(0.2, undefined);
    expect(sOut[TRAIL_SEGMENT.start]).toBeCloseTo(1, 5);

    // useUV2 + textureMode2 + revertTextureU2 computes UV2 independently of UV1
    const uv2Sim = new TrailRendererSimulation(
      baseTrail({
        textureMode: 'tile',
        revertTextureU: true,
        useUV2: true,
        textureMode2: 'stretch',
        revertTextureU2: true,
      }),
    );
    uv2Sim.step(0, mat4.fromTranslation(mat4.create(), [0, 0, 0]), true);
    uv2Sim.step(0.2, mat4.fromTranslation(mat4.create(), [2, 0, 0]), true);
    uv2Sim.write(0.2, undefined);
    expect(uv2Sim.uv2.length).toBe(2);
    expect(uv2Sim.uv2[0]).toBeCloseTo(1, 5);
    expect(uv2Sim.uv2[1]).toBeCloseTo(0, 5);
  });

  it('supports ParticleSystem.TrailModule worldSpace:false on world-space PS, current sizeAffectsLifetime, and smooth retiring tail', () => {
    const tr = (over: Partial<VfxTrails> = {}): VfxTrails => ({
      mode: 'particles',
      ratio: 1,
      lifetime: c(1),
      minVertexDistance: 0,
      textureMode: 'stretch',
      ribbonCount: 1,
      worldSpace: false,
      dieWithParticles: false,
      sizeAffectsWidth: false,
      sizeAffectsLifetime: false,
      inheritParticleColor: false,
      colorOverLifetime: { kind: 'color', color: [1, 1, 1, 1] },
      widthOverTrail: c(0.5),
      colorOverTrail: { kind: 'color', color: [1, 1, 1, 1] },
      splitSubEmitterRibbons: false,
      attachRibbonsToTransform: false,
      ...over,
    });

    // World-space PS with trails.worldSpace = false moves laid trail points with emitter jump
    const fxLocalTrail = effect(
      system({
        simulationSpace: 'world',
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
        velocityOverLifetime: { linear: { x: c(1), y: c(0), z: c(0) }, space: 'local' },
        trails: tr({ worldSpace: false }),
        renderer: { ...system().renderer, trailMaterial: 'fx' },
      }),
    );
    const simLocal = simulate(fxLocalTrail);
    run(simLocal, 0.2, 60);
    run(simLocal, 0.25, 60, mat4.fromTranslation(mat4.create(), [0, 10, 0]));
    const trailBatch = simLocal.batches.find((b) => b.mode === 'trail')!;
    const tailY =
      trailBatch.instances[
        (trailBatch.count - 1) * PARTICLE_INSTANCE_FLOATS + TRAIL_SEGMENT.end + 1
      ];
    expect(tailY).toBeCloseTo(10, 4);

    // sizeAffectsLifetime uses CURRENT particle size (not startSize * 1)
    const growing = effect(
      system({
        simulationSpace: 'local',
        startLifetime: c(2),
        startSize: { separate: false, x: c(1) },
        sizeOverLifetime: { separate: false, x: { kind: 'curve', samples: [1, 0.05], scale: 1 } },
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
        velocityOverLifetime: { linear: { x: c(1), y: c(0), z: c(0) }, space: 'local' },
        trails: tr({ lifetime: c(0.4), sizeAffectsLifetime: true, dieWithParticles: true }),
        renderer: { ...system().renderer, trailMaterial: 'fx' },
      }),
    );
    const unshrunk = effect(
      system({
        ...growing.systems[0],
        sizeOverLifetime: undefined,
      }),
    );
    const simGrow = run(simulate(growing), 1.5, 60);
    const simConst = run(simulate(unshrunk), 1.5, 60);
    const cntGrow = simGrow.batches.find((b) => b.mode === 'trail')!.count;
    const cntConst = simConst.batches.find((b) => b.mode === 'trail')!.count;
    expect(cntGrow).toBeLessThan(cntConst);

    // dieWithParticles: false smooth tail interpolation slides tail between expired anchor and next point
    const fxTail = effect(
      system({
        startLifetime: c(0.4),
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
        velocityOverLifetime: { linear: { x: c(1), y: c(0), z: c(0) }, space: 'local' },
        trails: tr({ lifetime: c(0.5), dieWithParticles: false }),
        renderer: { ...system().renderer, trailMaterial: 'fx' },
      }),
    );
    const simTail = run(simulate(fxTail), 0.35, 20);
    const tb = simTail.batches.find((b) => b.mode === 'trail')!;
    const tailX = tb.instances[(tb.count - 1) * PARTICLE_INSTANCE_FLOATS + TRAIL_SEGMENT.end];
    // Anchor at 0 expired at 0.2, next anchor at 0.05 expires at 0.25 -> smooth tail interpolates into (0, 0.25) instead of snapping to discrete 0.05 step
    expect(tailX).toBeGreaterThan(0.05);
    expect(tailX).toBeLessThan(0.2);
  });

  it('integrates Noise scrollSpeed, quality, remap, sizeAmount*strength, Rodrigues orbit, and LimitVelocity space/drag', () => {
    // 1. Noise scrollSpeed integration must NOT rewind when scrollSpeed drops to 0, and strength=0 zeroes sizeAmount
    const noiseFx = effect(
      system({
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
        startLifetime: c(10),
        noise: {
          separateAxes: true,
          strength: { separate: false, x: c(0) },
          frequency: 1,
          scrollSpeed: { kind: 'curve', samples: [2, 0], scale: 1 },
          damping: false,
          octaves: 1,
          octaveMultiplier: 0.5,
          octaveScale: 2,
          quality: 0,
          remapEnabled: true,
          remap: { separate: false, x: c(0.5) },
          positionAmount: c(1),
          rotationAmount: c(0),
          sizeAmount: c(5),
        },
      }),
    );
    const nSim = run(simulate(noiseFx), 1, 60);
    // Because strength = 0, sizeAmount has zero effect -> size stays 1
    expect(nSim.batches[0].instances[PARTICLE_INSTANCE.size]).toBeCloseTo(1, 5);

    // 2. Rodrigues orbital preserves orbit radius on high omega without outward centrifugal spiral
    const orbitFx = effect(
      system({
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
        startLifetime: c(5),
        startSpeed: c(0),
        shape: {
          type: 'edge',
          radius: 1,
          radiusThickness: 0,
          angle: 0,
          arc: Math.PI * 2,
          arcMode: 'burstSpread',
          length: 1,
          donutRadius: 0,
          boxThickness: [0, 0, 0],
          position: [1, 0, 0],
          rotation: [0, 0, 0, 1],
          scale: [1, 1, 1],
          alignToDirection: false,
          randomDirection: 0,
          sphericalDirection: 0,
          randomPosition: 0,
          meshEmitFrom: 'vertex',
        },
        velocityOverLifetime: {
          linear: { x: c(0), y: c(0), z: c(0) },
          space: 'local',
          orbital: { x: c(0), y: c(0), z: c(Math.PI * 4) },
        },
      }),
    );
    const oSim = run(simulate(orbitFx), 1, 30);
    const px = oSim.batches[0].instances[PARTICLE_INSTANCE.position];
    const py = oSim.batches[0].instances[PARTICLE_INSTANCE.position + 1];
    // Spawned at x=2 -> Rodrigues preserves exact circular radius 2.0 even at 4*pi rad/s
    expect(Math.hypot(px, py)).toBeCloseTo(2, 4);

    // 3. Cone spread atan((r/R)*tan(angle)) + negative shape.scale flipping direction
    const cone = resolveShape(
      {
        type: 'cone',
        radius: 2,
        radiusThickness: 1,
        angle: Math.PI / 4,
        arc: Math.PI * 2,
        arcMode: 'random',
        length: 1,
        donutRadius: 0,
        boxThickness: [0, 0, 0],
        position: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, -1],
        alignToDirection: false,
        randomDirection: 0,
        sphericalDirection: 0,
        randomPosition: 0,
        meshEmitFrom: 'vertex',
      },
      undefined,
    );
    const rnd = new ParticleRandom(5);
    const draw = Float32Array.from({ length: PARTICLE_RANDOMS }, () => rnd.next());
    const shapeOut = new Float32Array(10);
    sampleShape(cone, draw, 0, 0, 1, 0, 0, shapeOut);
    // Z scale = -1 flips emitted +Z direction to negative Z
    expect(shapeOut[5]).toBeLessThan(0);

    // 4. TextureSheetAnimation end-of-life holds last frame (no wrap to 0) & speed mode
    const sheetFx = effect(
      system({
        startLifetime: c(1),
        startSpeed: c(5),
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
        textureSheet: {
          tilesX: 4,
          tilesY: 1,
          mode: 'wholeSheet',
          rowMode: 'custom',
          row: 0,
          frameOverTime: { kind: 'curve', samples: [0, 1], scale: 1 },
          startFrame: c(0),
          cycles: 1,
          timeMode: 'speed',
          speedRange: [0, 10],
        },
      }),
    );
    const sSim = run(simulate(sheetFx), 0.1, 60);
    // Speed = 5 in [0, 10] -> normalized 0.5 -> frame = 2
    expect(sSim.batches[0].instances[PARTICLE_INSTANCE.frame]).toBeCloseTo(2, 4);

    // 5. Birth SubEmitter delay + simulationSpeed
    const birthFx = effect(
      system({
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
        startLifetime: c(2),
        subEmitters: [{ system: 1, type: 'birth', inherit: [], probability: 1 }],
      }),
      system({
        startDelay: c(0.5),
        simulationSpeed: 2,
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
      }),
    );
    const bSim = simulate(birthFx);
    run(bSim, 0.2, 60);
    expect(bSim.batches[1].count).toBe(0);
    run(bSim, 0.35, 60); // 0.35 * simulationSpeed(2) = 0.7 > delay(0.5) -> burst fires!
    expect(bSim.batches[1].count).toBe(1);
  });

  it('prevents multi-step EffectPose overwrite when billboards or followBones are present', () => {
    const fx = effect(
      system({
        simulationSpace: 'world',
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
        startSpeed: c(0),
      }),
    );
    // Node 0 animates X from 0 to 10 over 1s; add a billboard helper to exercise placeNodeWorld
    fx.billboards = [{ node: 0, mode: 'vertical', rotation: [0, 0, 0] }];
    fx.animations = [
      {
        clip: 'move',
        rate: 1,
        frames: 2,
        loop: false,
        speed: 1,
        tracks: [{ node: 0, position: [0, 0, 0, 10, 0, 0] }],
      },
    ];
    const sim = simulate(fx);
    sim.setCameraWorld(mat4.fromTranslation(mat4.create(), [0, 0, 10]));
    // Jump directly from 0 -> 1.0s in a single advance(): particle born at step 1 (t=0) must spawn near 0, NOT overwritten at t=1.0 (x=10)!
    sim.advance(1.0, IDENTITY, undefined);
    sim.write(undefined);
    expect(sim.batches[0].instances[PARTICLE_INSTANCE.position]).toBeLessThan(1.0);
  });

  it('evaluates bloom, vignette weighted blend, sorted screenMaterials, volumes, quadScreenFits, and scaleByFovs', () => {
    const { sim } = makeEffectWithResources(
      [],
      {
        materials: {
          matLow: { materialKey: 'matLow', material: { materialType: 'normal' } as never },
          matHigh: { materialKey: 'matHigh', material: { materialType: 'normal' } as never },
        },
      },
      (fx) => {
        fx.nodes.push({
          name: 'qsf',
          parent: 0,
          position: [0, 0, 0],
          rotation: [0, 0, 0, 1],
          scale: [1, 1, 1],
          active: true,
        });
        fx.nodes.push({
          name: 'sfv',
          parent: 0,
          position: [0, 0, 0],
          rotation: [0, 0, 0, 1],
          scale: [1, 1, 1],
          active: true,
        });
        fx.screenEffects = [
          {
            kind: 'bloom',
            node: 0,
            enabled: true,
            priority: 5,
            intensity: 0.7,
            threshold: 0.1,
            useAdditiveMode: true,
            additiveIntensity: 0.3,
            additiveScatter: 0.65,
            additiveThreshold: 1.0,
            tint: [1, 0.8, 0.6],
          },
          {
            kind: 'vignette',
            node: 0,
            enabled: true,
            priority: 1,
            intensity: 0.4,
            color: [0.1, 0, 0],
            smoothness: 0.2,
            rounded: true,
            useIntensityWeightedBlend: true,
          },
          {
            kind: 'screenMaterial',
            node: 0,
            enabled: true,
            priority: 20,
            material: 'matHigh',
            meshMode: 'triangle',
          },
          {
            kind: 'screenMaterial',
            node: 0,
            enabled: true,
            priority: 5,
            material: 'matLow',
            meshMode: 'triangle',
          },
        ];
        fx.volumes = [
          {
            kind: 'urpVolume',
            node: 0,
            enabled: true,
            priority: 10,
            weight: 0.5,
            blendFactor: 1,
            characterVolume: { charMainLightIntensity: 2.0 },
            vignette: { intensity: 0.8, color: [0, 0.5, 0], smoothness: 0.4, rounded: true },
            colorAdjustments: { saturation: -40, colorFilter: [1, 1, 1] },
            shadowsMidtonesHighlights: {
              shadows: [0.5, 0.5, 0.5],
              midtones: [1, 1, 1],
              highlights: [1, 1, 1],
            },
          },
        ];
        fx.quadScreenFits = [
          {
            node: 1,
            scaleFitMode: 1,
            uniformReference: 1,
            uniformScaleMultiplier: 0.5,
            keepInFrontOfCamera: true,
            screenViewportPos: [0.5, 0.5],
            useFixedDistance: true,
            distanceToCamera: 10,
            rotateToCamera: true,
            rotation: [0, 0, 0],
          },
        ];
        fx.scaleByFovs = [{ node: 2, defaultFOV: 60, defaultScale: [1, 1, 1] }];
        fx.animations = [
          {
            clip: 'v',
            rate: 1,
            frames: 2,
            loop: false,
            speed: 1,
            tracks: [{ node: 0, volume: { weight: [1, 1] } }],
          },
        ];
      },
    );

    const camWorld = mat4.fromTranslation(mat4.create(), [0, 0, 5]);
    sim.setCameraWorld(camWorld, {
      fovRad: (90 * Math.PI) / 180,
      aspect: 16 / 9,
      near: 0.1,
      far: 1000,
      forward: [0, 0, -1],
    });
    run(sim, 0.1, 60);

    const out = noScreenEffects();
    sim.screenEffects(out);
    expect(out.bloom?.active).toBe(true);
    expect(out.bloom?.additiveIntensity).toBeCloseTo(0.3, 5);
    expect(out.vignette.useIntensityWeightedBlend).toBe(true);
    expect(out.vignette.volumeIntensity).toBeCloseTo(0.8, 5);
    expect(out.characterVolume?.intensity).toBeCloseTo(2.0, 5);
    expect(out.colorAdjustments?.saturation).toBeCloseTo(-40, 5);
    expect(out.shadowsMidtonesHighlights?.shadows[0]).toBeCloseTo(0.5, 5);
    expect(out.screenMaterials?.map((m) => m.materialKey)).toEqual(['matLow', 'matHigh']);
    expect(out.screenMaterial?.materialKey).toBe('matHigh');

    // QuadScreenFit at z = camZ(5) - 10 = -5, viewHeight = 2*10*tan(45deg) = 20 -> uniform scale = 10
    const qsfMat = mat4.create();
    sim.placeNodeWorld(1, IDENTITY, camWorld, qsfMat);
    expect(qsfMat[14]).toBeCloseTo(-5, 4);
    expect(Math.hypot(qsfMat[4], qsfMat[5], qsfMat[6])).toBeCloseTo(10, 4);

    // ScaleByFov from defaultFOV 60 to 90deg -> tan(45)/tan(30) = sqrt(3) ~ 1.732
    const sfvMat = mat4.create();
    sim.placeNodeWorld(2, IDENTITY, camWorld, sfvMat);
    expect(Math.hypot(sfvMat[0], sfvMat[1], sfvMat[2])).toBeCloseTo(Math.sqrt(3), 4);
  });

  it('writes TRAIL_SEGMENT.startU2/endU2 and batch.useTrailUV2 onto trail batches', () => {
    const fx = effect();
    fx.trailRenderers = [
      {
        node: 0,
        material: 'fx',
        delay: 0,
        duration: 10,
        timeLength: 5,
        timeLengthOverLife: c(1),
        maxDistance: 100,
        width: c(1),
        color: { kind: 'color', color: [1, 1, 1, 1] },
        textureMode: 'tile',
        stretchUVByDistance: false,
        revertTextureU: true,
        smoothTail: false,
        sortingOrder: 0,
        useUV2: true,
        textureMode2: 'stretch',
        revertTextureU2: true,
      },
    ];
    const sim = simulate(fx);
    expect(sim.batches[0].useTrailUV2).toBe(true);
    sim.advance(0, mat4.fromTranslation(mat4.create(), [0, 0, 0]), undefined);
    sim.advance(0.2, mat4.fromTranslation(mat4.create(), [2, 0, 0]), undefined);
    sim.write(undefined);
    const b = sim.batches[0];
    expect(b.count).toBe(11);
    expect(b.instances[TRAIL_SEGMENT.startU2]).toBeCloseTo(1, 5);
    expect(b.instances[(b.count - 1) * PARTICLE_INSTANCE_FLOATS + TRAIL_SEGMENT.endU2]).toBeCloseTo(
      0,
      5,
    );
  });

  it('simulates LineRenderer with world/local space, loop, transformZ alignment, and track.line curves', () => {
    const { sim } = makeEffectWithResources([], undefined, (fx) => {
      fx.nodes.push({
        name: 'lineNode',
        parent: 0,
        position: [10, 0, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
        active: true,
      });
      fx.lineRenderers = [
        {
          node: 1,
          material: 'fx',
          positions: [
            [0, 0, 0],
            [2, 0, 0],
            [2, 2, 0],
          ],
          useWorldSpace: false,
          loop: true,
          widthMultiplier: 1,
          widthCurve: c(0.5),
          color: { kind: 'color', color: [1, 0.5, 0.25, 1] },
          textureMode: 'stretch',
          sortingOrder: 7,
          alignment: 'transformZ',
        },
      ];
      fx.animations = [
        {
          clip: 'lineAnim',
          rate: 1,
          frames: 2,
          loop: false,
          speed: 1,
          tracks: [{ node: 1, line: { widthMultiplier: [2, 4], enabled: [1, 1] } }],
        },
      ];
    });

    run(sim, 0.5, 60);
    const b = sim.batches[0];
    expect(b.mode).toBe('trail');
    expect(b.alignment).toBe('local');
    expect(b.sortingOrder).toBe(7);
    // 3 vertices with loop: true => 3 segments closing back to vertex 0 at (10, 0, 0)
    expect(b.count).toBe(3);
    expect(b.instances[TRAIL_SEGMENT.start]).toBeCloseTo(10, 4);
    expect(b.instances[2 * PARTICLE_INSTANCE_FLOATS + TRAIL_SEGMENT.end]).toBeCloseTo(10, 4);
    // Animated widthMultiplier at t=0.5 is 3.0 * widthCurve(0.5) = 1.5
    expect(b.instances[TRAIL_SEGMENT.width]).toBeCloseTo(1.5, 4);
    // TransformZ (+Z) crossed with first segment tangent (+X,+Y) produces perpendicular side in XY
    const stx = b.instances[TRAIL_SEGMENT.startTangent];
    const sty = b.instances[TRAIL_SEGMENT.startTangent + 1];
    const stz = b.instances[TRAIL_SEGMENT.startTangent + 2];
    expect(Math.hypot(stx, sty, stz)).toBeCloseTo(1, 4);
    expect(Math.abs(stz)).toBeLessThan(1e-4);
  });

  it('evaluates ParticleSystemForceField shapes, forces, drag, and ExternalForcesModule', () => {
    const { sim } = makeEffectWithResources(
      [
        {
          simulationSpace: 'world',
          startLifetime: c(5),
          startSpeed: c(0),
          startSize: { separate: false, x: c(2) },
          emission: {
            rateOverTime: c(0),
            rateOverDistance: c(0),
            bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
          },
          externalForces: { multiplier: 2, influenceFilter: 0 },
        },
      ],
      undefined,
      (fx) => {
        fx.nodes.push({
          name: 'ff',
          parent: 0,
          position: [1, 0, 0],
          rotation: [0, 0, 0, 1],
          scale: [1, 1, 1],
          active: true,
        });
        fx.forceFields = [
          {
            node: 1,
            enabled: true,
            shape: 'sphere',
            startRange: 0,
            endRange: 5,
            directionForce: [0, 3, 0],
            gravity: 2,
            gravityFocus: 0,
            rotationSpeed: 0,
            rotationAttraction: 0,
            drag: 0,
            multiplyDragByParticleSize: false,
            multiplyDragByParticleVelocity: false,
          },
        ];
      },
    );

    run(sim, 0.25, 60);
    const b = sim.batches[0];
    expect(b.count).toBe(1);
    // Particle at (0,0,0) gets directionForce.y = 3 * mul(2) = 6 m/s^2 upward and gravity toward +X (1,0,0)
    expect(b.instances[PARTICLE_INSTANCE.velocity + 1]).toBeGreaterThan(1.0);
    expect(b.instances[PARTICLE_INSTANCE.velocity]).toBeGreaterThan(0.5);

    // Outside box shape range receives zero force
    const { sim: boxOut } = makeEffectWithResources(
      [
        {
          simulationSpace: 'world',
          startLifetime: c(5),
          startSpeed: c(0),
          emission: {
            rateOverTime: c(0),
            rateOverDistance: c(0),
            bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
          },
          externalForces: { multiplier: 1, influenceFilter: 0 },
        },
      ],
      undefined,
      (fx) => {
        fx.nodes.push({
          name: 'boxFf',
          parent: 0,
          position: [10, 0, 0],
          rotation: [0, 0, 0, 1],
          scale: [1, 1, 1],
          active: true,
        });
        fx.forceFields = [
          {
            node: 1,
            enabled: true,
            shape: 'box',
            startRange: 0,
            endRange: 2,
            directionForce: [0, 10, 0],
            gravity: 0,
            gravityFocus: 0,
            rotationSpeed: 0,
            rotationAttraction: 0,
            drag: 0,
            multiplyDragByParticleSize: false,
            multiplyDragByParticleVelocity: false,
          },
        ];
      },
    );
    run(boxOut, 0.2, 60);
    expect(boxOut.batches[0].instances[PARTICLE_INSTANCE.velocity + 1]).toBeCloseTo(0, 5);
  });

  it('suppresses LODGroup culledNodes in ParticleEffectSimulation and EffectMeshSystem', async () => {
    (World as unknown as { instance: World | null }).instance = null;
    const world = new World();
    world.addSystem(new EffectMeshSystem());

    const fxDef = effect(
      system({
        node: 1,
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
      }),
      system({
        node: 2,
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
      }),
    );
    fxDef.nodes.push(
      {
        name: 'lod0',
        parent: 0,
        position: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
        active: true,
      },
      {
        name: 'lod1',
        parent: 0,
        position: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
        active: true,
      },
    );
    fxDef.meshRenderers = [
      { node: 1, mesh: 'm0.glb', materials: ['fx'] },
      { node: 2, mesh: 'm1.glb', materials: ['fx'] },
    ];
    fxDef.lodGroups = [{ node: 0, lod0Nodes: [1], culledNodes: [2] }];

    const res: ParticleEffectResources = {
      materials: { fx: { materialKey: 'fx', material: { materialType: 'normal' } as never } },
      meshRenderers: [
        { renderer: 0, assetId: 'asset_lod0' },
        { renderer: 1, assetId: 'asset_lod1' },
      ],
    };
    const sim = new ParticleEffectSimulation(fxDef, res, 'lod', 1);
    expect(sim.systems).toHaveLength(1);
    expect(sim.systems[0].node).toBe(1);

    const e = world.createEntity('effect');
    e.addComponent(
      world.createComponent(ParticleEffectComponent, {
        effect: fxDef,
        resources: res,
        clock: { kind: 'free' },
      }),
    );
    e.addComponent(world.createComponent(Transform3DComponent, { position: [0, 0, 0] }));
    world.addEntity(e);
    await world.updateRender(1 / 60);
    const meshes = world.getEntitiesWithComponents([EffectMeshComponent]);
    expect(meshes).toHaveLength(1);
    expect(
      meshes[0].getComponent<EffectMeshComponent>(EffectMeshComponent.componentName).node,
    ).toBe(1);
  });

  it('applies HGWindMotor + track.wind to particles and ClothSystem.wind', () => {
    (World as unknown as { instance: World | null }).instance = null;
    const world = new World();
    const pSys = new ParticleSimulationSystem();
    const clothSys = new ClothSystem();
    world.addSystem(pSys);
    world.addSystem(clothSys);

    const res: ParticleEffectResources = {
      materials: { fx: { materialKey: 'fx', material: { materialType: 'normal' } as never } },
    };
    const fx = effect(
      system({
        simulationSpace: 'world',
        startLifetime: c(5),
        startSpeed: c(0),
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
        externalForces: { multiplier: 1, influenceFilter: 0 },
      }),
    );
    fx.nodes[0].position = [0, 0, -1];
    fx.windMotors = [
      {
        node: 0,
        enabled: true,
        speed: 10,
        ramp: 0,
        inward: false,
        shape: 'ball',
        radius: 8,
        angle: 360,
      },
    ];
    fx.animations = [
      {
        clip: 'w',
        rate: 1,
        frames: 2,
        loop: false,
        speed: 1,
        tracks: [{ node: 0, wind: { speed: [4, 4] } }],
      },
    ];

    const fxEntity = world.createEntity('effect');
    fxEntity.addComponent(world.createComponent(Transform3DComponent, { position: [0, 0, 0] }));
    fxEntity.addComponent(
      world.createComponent(ParticleEffectComponent, {
        effect: fx,
        resources: res,
        clock: { kind: 'free' },
      }),
    );
    fxEntity.addComponent(world.createComponent(ParticleRenderComponent, undefined as never));
    world.addEntity(fxEntity);

    // Character with ClothComponent + WindComponent within motor radius (motor at z = -1, cloth at z = 4 -> r = 5 <= 8 -> 4 * (1 - (5/8)^2) = 2.4375 m/s along +Z)
    const env = world.createEntity('object');
    env.addComponent(world.createComponent(WindComponent, { direction: [1, 0, 0], speed: 1 }));
    world.addEntity(env);

    const clothAssetId = 'test_cloth_model_wind';
    const rig = {
      particleCount: 1,
      parent: new Int32Array([-1]),
      node: new Int32Array([0]),
      depth: new Int32Array([0]),
      chain: new Int32Array([0]),
      colliders: { count: 0, shape: new Uint32Array(0), node: new Int32Array(0) },
      colliderSlack: new Float32Array(0),
      teleportDistance: 10,
      teleportRotation: Math.PI,
      levels: [{ start: 0, count: 1 }],
      chains: [],
      links: [],
      linkGroups: [],
      radius: new Float32Array([0.1]),
      anchor: new Float32Array([0, 0, 0]),
      rest: new Float32Array([0, 0, 0]),
      maxDistance: new Float32Array([1]),
      backstop: new Float32Array([0]),
      backstopRadius: new Float32Array([0]),
    };
    assetRegistry.register<'gltf'>(
      clothAssetId,
      {
        meshes: [],
        instances: [],
        nodes: [
          {
            name: 'root',
            translation: [0, 0, 0],
            rotation: [0, 0, 0, 1],
            scale: [1, 1, 1],
            children: [],
          },
        ],
        roots: [0],
        cloth: rig as never,
      } as never,
      { type: 'gltf', dependencies: [], lifecycle: 'persistent' },
    );

    const charEntity = world.createEntity('object');
    charEntity.addComponent(world.createComponent(Transform3DComponent, { position: [0, 0, 4] }));
    charEntity.addComponent(
      world.createComponent(Mesh3DComponent, {
        descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId: clothAssetId },
      }),
    );
    const skel = world.createComponent(SkeletonComponent, undefined as never) as SkeletonComponent;
    skel.worldMatrices = new Float32Array(mat4.create());
    charEntity.addComponent(skel);
    charEntity.addComponent(world.createComponent(ClothComponent, {}));
    world.addEntity(charEntity);

    // Emit particle at z = -1 then move effect forward or keep particle slightly off motor center (r > 0 for ball wind)
    fx.systems[0].shape = {
      type: 'box',
      radius: 1,
      radiusThickness: 1,
      angle: 0,
      arc: 360,
      arcMode: 'random',
      length: 1,
      donutRadius: 0,
      boxThickness: [0, 0, 0],
      position: [0, 0, 1],
      rotation: [0, 0, 0, 1],
      scale: [0, 0, 0],
      alignToDirection: false,
      randomDirection: 0,
      sphericalDirection: 0,
      randomPosition: 0,
      meshEmitFrom: 'vertex',
    };

    pSys.update(0.1);
    clothSys.update(0.1);

    const pBatch = fxEntity.getComponent<ParticleRenderComponent>(
      ParticleRenderComponent.componentName,
    ).batches[0];
    // Particle at r = 1 along +Z blown outward by animated wind speed 4 m/s
    expect(pBatch.instances[PARTICLE_INSTANCE.velocity + 2]).toBeGreaterThan(0.2);

    const job = charEntity.getComponent<ClothComponent>(ClothComponent.componentName).job!;
    // Base WindComponent (1,0,0)*1 + HGWindMotor (0,0,1)*4*(1-(5/8)^2) = (1, 0, 2.4375)
    expect(job.wind[0]).toBeCloseTo(1, 4);
    expect(job.wind[2]).toBeCloseTo(2.4375, 4);
  });

  it('resolves runtime VFXFollowBoneTool targetPath against host SkeletonComponent and active camera', () => {
    (World as unknown as { instance: World | null }).instance = null;
    const world = new World();
    const pSys = new ParticleSimulationSystem();
    world.addSystem(pSys);

    const cam = world.createEntity('object');
    cam.addComponent(world.createComponent(Transform3DComponent, { position: [0, 5, 12] }));
    cam.addComponent(
      world.createComponent(Camera3DComponent, { fov: 60, aspectRatio: 16 / 9, target: [0, 5, 0] }),
    );
    cam.addComponent(world.createComponent(ActiveCameraTag, undefined as never));
    world.addEntity(cam);

    const skelAssetId = 'test_follow_bone_skeleton';
    assetRegistry.register<'gltf'>(
      skelAssetId,
      {
        meshes: [],
        instances: [],
        nodes: [
          {
            name: 'Root',
            translation: [0, 0, 0],
            rotation: [0, 0, 0, 1],
            scale: [1, 1, 1],
            children: [1],
          },
          {
            name: 'HandR',
            translation: [0, 0, 0],
            rotation: [0, 0, 0, 1],
            scale: [1, 1, 1],
            children: [],
          },
        ],
        roots: [0],
      } as never,
      { type: 'gltf', dependencies: [], lifecycle: 'persistent' },
    );

    const host = world.createEntity('object');
    host.addComponent(world.createComponent(Transform3DComponent, { position: [10, 0, 0] }));
    host.addComponent(
      world.createComponent(Mesh3DComponent, {
        descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId: skelAssetId },
      }),
    );
    const skel = world.createComponent(SkeletonComponent, undefined as never) as SkeletonComponent;
    const rootM = mat4.create();
    const handM = mat4.fromTranslation(mat4.create(), [2, 3, 4]);
    skel.worldMatrices = Float32Array.from([...rootM, ...handM]);
    host.addComponent(skel);
    world.addEntity(host);

    const fx = effect(
      system({
        node: 1,
        simulationSpace: 'world',
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
      }),
      system({
        node: 2,
        simulationSpace: 'world',
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
      }),
    );
    fx.nodes.push(
      {
        name: 'followHand',
        parent: 0,
        position: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
        active: true,
      },
      {
        name: 'followCam',
        parent: 0,
        position: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
        active: true,
      },
    );
    fx.followBones = [
      { node: 1, targetNode: -1, targetPath: 'Root/HandR', followRotation: false },
      { node: 2, targetNode: -1, targetPath: 'MainCamera', followRotation: false },
    ];

    const fxEntity = world.createEntity('effect');
    fxEntity.addComponent(world.createComponent(Transform3DComponent, { position: [0, 0, 0] }));
    fxEntity.addComponent(world.createComponent(VisibilityParentComponent, { parent: host.id }));
    fxEntity.addComponent(
      world.createComponent(ParticleEffectComponent, {
        effect: fx,
        resources: {
          materials: { fx: { materialKey: 'fx', material: { materialType: 'normal' } as never } },
        },
        clock: { kind: 'free' },
      }),
    );
    fxEntity.addComponent(world.createComponent(ParticleRenderComponent, undefined as never));
    world.addEntity(fxEntity);

    pSys.update(0.05);
    const render = fxEntity.getComponent<ParticleRenderComponent>(
      ParticleRenderComponent.componentName,
    );
    // Node 1 follows host (10,0,0) + HandR (2,3,4) = (12, 3, 4)
    expect(render.batches[0].instances[PARTICLE_INSTANCE.position]).toBeCloseTo(12, 4);
    expect(render.batches[0].instances[PARTICLE_INSTANCE.position + 1]).toBeCloseTo(3, 4);
    expect(render.batches[0].instances[PARTICLE_INSTANCE.position + 2]).toBeCloseTo(4, 4);
    // Node 2 follows active camera at (0, 5, 12)
    expect(render.batches[1].instances[PARTICLE_INSTANCE.position]).toBeCloseTo(0, 4);
    expect(render.batches[1].instances[PARTICLE_INSTANCE.position + 1]).toBeCloseTo(5, 4);
    expect(render.batches[1].instances[PARTICLE_INSTANCE.position + 2]).toBeCloseTo(12, 4);
  });

  it('applies VfxNodeTrack.particleSystem clip curves (burstCount, shape, startColorAlpha, rotOL, limitSpeed, forceOL)', () => {
    const fx = effect(
      system({
        startLifetime: c(5),
        startSpeed: c(0),
        startColor: { kind: 'color', color: [1, 1, 1, 1] },
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0.1, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
        shape: {
          type: 'edge',
          radius: 1,
          radiusThickness: 0,
          angle: 0,
          arc: Math.PI * 2,
          arcMode: 'burstSpread',
          length: 1,
          donutRadius: 0,
          boxThickness: [0, 0, 0],
          position: [0, 0, 0],
          rotation: [0, 0, 0, 1],
          scale: [1, 1, 1],
          alignToDirection: false,
          randomDirection: 0,
          sphericalDirection: 0,
          randomPosition: 0,
          meshEmitFrom: 'vertex',
        },
        forceOverLifetime: { x: c(0), y: c(0), z: c(0), space: 'local' },
        limitVelocityOverLifetime: {
          separateAxes: false,
          speed: { separate: false, x: c(100) },
          space: 'local',
          dampen: 1,
          drag: c(0),
          multiplyDragBySize: false,
          multiplyDragByVelocity: false,
        },
        rotationOverLifetime: { separate: false, x: c(0) },
      }),
    );
    fx.animations = [
      {
        clip: 'ps',
        rate: 1,
        frames: 2,
        loop: false,
        speed: 1,
        tracks: [
          {
            node: 0,
            particleSystem: {
              burstCount: { '0': [4, 4] },
              shapeRadius: [3, 3],
              shapeScale: [2, 1, 1, 2, 1, 1],
              startColorAlpha: [0.25, 0.25],
              forceOverLifetime: [20, 0, 0, 20, 0, 0],
              limitSpeed: [1.5, 1.5],
              rotationOverLifetime: [2, 2],
            },
          },
        ],
      },
    ];
    const sim = run(simulate(fx), 0.5, 60);
    const b = sim.batches[0];
    // burstCount keyed to 4
    expect(b.count).toBe(4);
    // startColorAlpha keyed to 0.25
    expect(b.instances[PARTICLE_INSTANCE.color + 3]).toBeCloseTo(0.25, 4);
    // limitSpeed keyed to 1.5 clamps velocity accelerated by forceOverLifetime (20)
    expect(b.instances[PARTICLE_INSTANCE.velocity]).toBeCloseTo(1.5, 3);
    // rotationOverLifetime keyed to 2 rad/s over 0.4s -> ~0.8 rad
    expect(b.instances[PARTICLE_INSTANCE.rotation + 2]).toBeCloseTo(0.8, 1);
    // edge spawn at index 0 with f=0 -> -radius * scaleX = -(3 * 2) = -6, negated by x-mirror -> +6 before force
    expect(b.instances[PARTICLE_INSTANCE.position]).toBeGreaterThan(6);
  });

  it('implements ringBufferMode, allowRoll:false, bySpeed modules, custom simulationSpace, and Fixed gradient', () => {
    // 1. Fixed gradient steps sharply at sample boundaries without blending
    const fixedGrad = {
      kind: 'gradient' as const,
      mode: 'fixed' as const,
      samples: [1, 0, 0, 1, 0, 0, 1, 1],
    };
    const gOut = new Float32Array(4);
    evalGradient(fixedGrad, 0.4, 0, gOut, 0);
    expect(Array.from(gOut)).toEqual([1, 0, 0, 1]);
    evalGradient(fixedGrad, 1.0, 0, gOut, 0);
    expect(Array.from(gOut)).toEqual([0, 0, 1, 1]);

    // 2. ringBufferMode: pauseUntilReplaced holds expired particles until maxParticles overflows, then evicts oldest
    const ringFx = effect(
      system({
        maxParticles: 2,
        ringBufferMode: 'pauseUntilReplaced',
        startLifetime: c(0.1),
        startSpeed: c(0),
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 5, interval: 0.2, probability: 1 }],
        },
        colorOverLifetime: { kind: 'gradient', samples: [1, 0, 0, 1, 0, 1, 0, 1] },
      }),
    );
    const rSim = run(simulate(ringFx), 0.5, 60);
    // Bursts at t=0, 0.2, 0.4 -> 3 emitted, maxParticles=2 -> oldest (t=0) evicted, t=0.2 paused at agePercent=1, t=0.4 alive at age=0.1 -> agePercent=1
    expect(rSim.batches[0].count).toBe(2);
    expect(rSim.batches[0].instances[PARTICLE_INSTANCE.agePercent]).toBeCloseTo(1, 5);

    // 3. ringBufferMode: loopUntilReplaced wraps age within ringBufferLoopRange
    const loopRingFx = effect(
      system({
        maxParticles: 2,
        ringBufferMode: 'loopUntilReplaced',
        ringBufferLoopRange: [0.2, 0.8],
        startLifetime: c(1),
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
      }),
    );
    const lrSim = run(simulate(loopRingFx), 0.9, 60);
    expect(lrSim.batches[0].count).toBe(1);
    const agePct = lrSim.batches[0].instances[PARTICLE_INSTANCE.agePercent];
    expect(agePct).toBeGreaterThanOrEqual(0.2);
    expect(agePct).toBeLessThanOrEqual(0.8);

    // 4. allowRoll: false counter-rotates rolled camera while preserving upright camera roll=0
    const noRollFx = effect(
      system({
        startRotation: { separate: false, x: c(0.25) },
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
        renderer: { ...system().renderer, allowRoll: false },
      }),
    );
    const nrSim = simulate(noRollFx);
    const rolledCam = mat4.fromZRotation(mat4.create(), Math.PI / 4);
    nrSim.setCameraWorld(rolledCam, {
      fovRad: Math.PI / 4,
      aspect: 1,
      near: 0.1,
      far: 100,
      forward: [0, 0, -1],
    });
    run(nrSim, 0.1, 60);
    // Unroll delta for +45deg camera roll is -45deg (-pi/4), so 0.25 - pi/4
    expect(nrSim.batches[0].instances[PARTICLE_INSTANCE.rotation + 2]).toBeCloseTo(
      0.25 - Math.PI / 4,
      4,
    );

    // 5. lifetimeByEmitterSpeed, colorBySpeed, sizeBySpeed
    const speedFx = effect(
      system({
        simulationSpace: 'world',
        startLifetime: c(2),
        startSpeed: c(5),
        startSize: { separate: false, x: c(1) },
        lifetimeByEmitterSpeed: { curve: c(0.5), range: [0, 10] },
        colorBySpeed: {
          color: { kind: 'gradient', samples: [0, 0, 0, 1, 0.5, 1, 0.25, 1] },
          range: [0, 10],
        },
        sizeBySpeed: {
          curve: { separate: false, x: { kind: 'curve', samples: [1, 3], scale: 1 } },
          range: [0, 10],
        },
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
      }),
    );
    const spSim = run(simulate(speedFx), 0.1, 60);
    // startLifetime(2) * lifetimeByEmitterSpeed(0.5) = 1.0 -> at t=0.1, agePercent = 0.1
    expect(spSim.batches[0].instances[PARTICLE_INSTANCE.agePercent]).toBeCloseTo(0.1, 2);
    // speed=5 in [0,10] => u=0.5 => size=2, color.g=0.5
    expect(spSim.batches[0].instances[PARTICLE_INSTANCE.size]).toBeCloseTo(2, 3);
    expect(spSim.batches[0].instances[PARTICLE_INSTANCE.color + 1]).toBeCloseTo(0.5, 3);

    // 6. simulationSpace === 'custom' carries existing particles with customSimulationSpaceNode
    const customFx = effect(
      system({
        node: 1,
        simulationSpace: 'custom',
        customSimulationSpaceNode: 2,
        startSpeed: c(0),
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
      }),
    );
    customFx.nodes.push(
      {
        name: 'emitter',
        parent: 0,
        position: [1, 0, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
        active: true,
      },
      {
        name: 'customSpace',
        parent: 0,
        position: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
        active: true,
      },
    );
    customFx.animations = [
      {
        clip: 'moveCustom',
        rate: 1,
        frames: 2,
        loop: false,
        speed: 1,
        tracks: [{ node: 2, position: [0, 0, 0, 10, 0, 0] }],
      },
    ];
    const cSim = run(simulate(customFx), 1.0, 60);
    // Emitted at t=0 when emitter=(1,0,0) and custom=(0,0,0) => local=(1,0,0); at t=1 custom=(10,0,0) => world=(11,0,0)
    expect(cSim.batches[0].instances[PARTICLE_INSTANCE.position]).toBeCloseTo(11, 1);
  });

  it('triggers VFXPlayVFXAsset onto host EntityRenderVfxComponent, sets ditherAlpha, and gates distanceLodInfos', async () => {
    (World as unknown as { instance: World | null }).instance = null;
    const world = new World();
    const pSys = new ParticleSimulationSystem();
    const mSys = new EffectMeshSystem();
    world.addSystem(pSys);
    world.addSystem(mSys);

    const cam = world.createEntity('object');
    const camTransform = world.createComponent(Transform3DComponent, {
      position: [0, 0, 5],
    }) as Transform3DComponent;
    cam.addComponent(camTransform);
    cam.addComponent(
      world.createComponent(Camera3DComponent, { fov: 60, aspectRatio: 16 / 9, target: [0, 0, 0] }),
    );
    cam.addComponent(world.createComponent(ActiveCameraTag, undefined as never));
    world.addEntity(cam);

    const host = world.createEntity('object');
    const hostVfx = world.createComponent(EntityRenderVfxComponent, {
      clock: { kind: 'free' },
    }) as EntityRenderVfxComponent;
    host.addComponent(hostVfx);
    world.addEntity(host);

    const fx = effect(
      system({
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
      }),
    );
    fx.meshRenderers = [{ node: 0, mesh: 'mesh.glb', materials: ['fx'] }];
    fx.playVfxAssets = [{ node: 0, playTime: 0.2, entityVfx: ['ev_flash'] }];
    fx.logic = {
      duration: 1,
      loop: false,
      delay: 0,
      fadeOut: 0.5,
      autoFade: { fadeIn: 0, fadeOut: 0.5 },
      distanceLodInfos: { minDistance: 2, maxDistance: 10 },
    };
    const res: ParticleEffectResources = {
      materials: { fx: { materialKey: 'fx', material: { materialType: 'normal' } as never } },
      meshRenderers: [{ renderer: 0, assetId: 'lod_mesh_asset' }],
    };

    const fxEntity = world.createEntity('effect');
    fxEntity.addComponent(world.createComponent(Transform3DComponent, { position: [0, 0, 0] }));
    fxEntity.addComponent(world.createComponent(VisibilityParentComponent, { parent: host.id }));
    const fxComp = world.createComponent(ParticleEffectComponent, {
      effect: fx,
      resources: res,
      clock: { kind: 'free' },
    }) as ParticleEffectComponent;
    fxEntity.addComponent(fxComp);
    fxEntity.addComponent(world.createComponent(ParticleRenderComponent, undefined as never));
    world.addEntity(fxEntity);

    // Before playTime (0.1 < 0.2): nothing triggered; distance=5 in [2, 10] => visible
    pSys.update(0.1);
    mSys.update();
    expect(hostVfx.timeline).toHaveLength(0);
    expect(
      fxEntity.getComponent<ParticleRenderComponent>(ParticleRenderComponent.componentName)
        .batches[0].count,
    ).toBe(1);
    const [meshEntity] = world.getEntitiesWithComponents([EffectMeshComponent]);
    expect(
      meshEntity.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName).visible,
    ).toBe(true);

    // Past playTime (0.25 >= 0.2): ev_flash triggered on timeline
    pSys.update(0.15);
    expect(hostVfx.timeline.some((e) => e.kind === 'play' && e.name === 'ev_flash')).toBe(true);

    // During autoFade (t=1.25): meshMaterialOverride emits both alphaScale and ditherAlpha
    pSys.update(1.0);
    const ov = fxComp.simulation!.meshMaterialOverride(0, IDENTITY);
    expect(ov?.alphaScale).toBeCloseTo(0.5, 4);
    expect(ov?.ditherAlpha).toBeCloseTo(0.5, 4);

    // Move camera beyond maxDistance (50 > 10): both particle batch and mesh renderer are gated off
    camTransform.setPosition([0, 0, 50]);
    fxComp.elapsed = 0.3;
    pSys.update(0.05);
    mSys.update();
    expect(
      fxEntity.getComponent<ParticleRenderComponent>(ParticleRenderComponent.componentName)
        .batches[0].count,
    ).toBe(0);
    expect(
      meshEntity.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName).visible,
    ).toBe(false);

    // Move camera inside range and rewind before playTime: timeline trigger clears cleanly
    camTransform.setPosition([0, 0, 5]);
    fxComp.elapsed = 0.05;
    pSys.update(0.05);
    expect(hostVfx.timeline).toHaveLength(0);
  });

  it('finishes soft-stopped effects after stopEmittingAt + fadeOut instead of holding overlay forever', () => {
    const fx = effect(
      system({
        looping: true,
        emission: { rateOverTime: c(0), rateOverDistance: c(0), bursts: [] },
      }),
    );
    fx.logic = {
      duration: 10,
      loop: true,
      delay: 0,
      fadeOut: 0.5,
      autoFade: { fadeIn: 0, fadeOut: 0.5 },
    };
    fx.screenEffects = [
      {
        kind: 'vignette',
        node: 0,
        enabled: true,
        intensity: 0.3,
        color: [0, 0, 0],
        smoothness: 0.2,
        rounded: false,
      },
    ];
    const sim = simulate(fx);
    sim.advance(0.5, IDENTITY, undefined);
    expect(sim.finished(undefined)).toBe(false);
    sim.advance(1.2, IDENTITY, 1.0);
    // Within fadeOut (1.0 .. 1.5), autoFade is still active and finishes at >= 1.5
    expect(sim.finished(1.0)).toBe(false);
    expect(sim.meshMaterialOverride(0, IDENTITY)?.alphaScale).toBeCloseTo(0.6, 5);
    sim.advance(1.6, IDENTITY, 1.0);
    expect(sim.finished(1.0)).toBe(true);
  });

  it('computes sequenceFrameSt row/col/schedule and wraps frame indices cleanly', () => {
    const fx = effect();
    fx.nodes.push({
      name: 'seq',
      parent: 0,
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
      active: true,
    });
    // 2 cols x 2 rows, frame 2 (0-based 1): top row right column -> offset (0.5, 0.5)
    fx.sequenceFrames = [
      {
        node: 1,
        rowCount: 2,
        colCount: 2,
        autoPlayBack: false,
        firstFrame: 0,
        displayFrame: 2,
        playSpeed: 1,
        playFPS: 0,
        extendUV: 0,
      },
    ];
    const sim = simulate(fx);
    sim.advance(0.1, IDENTITY, undefined);
    expect(sim.meshMaterialOverride(1, IDENTITY)?.mainTexST).toEqual([0.5, 0.5, 0.5, 0.5]);

    // Auto-playback past 1 cycle wraps schedule via (x - floor(x))
    fx.sequenceFrames[0].autoPlayBack = true;
    fx.sequenceFrames[0].playFPS = 4;
    const autoSim = simulate(fx);
    autoSim.advance(1.25, IDENTITY, undefined);
    const st = autoSim.meshMaterialOverride(1, IDENTITY)?.mainTexST;
    expect(st?.[0]).toBeCloseTo(0.5);
    expect(st?.[1]).toBeCloseTo(0.5);
  });

  it('scales VFXQuadScreenFit by worldUnitsPerMetre when worldUnitsPerMetre != 1', () => {
    const makeQuad = () => {
      const fx = effect();
      fx.nodes.push({
        name: 'quad',
        parent: 0,
        position: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
        active: true,
      });
      fx.quadScreenFits = [
        {
          node: 1,
          enabled: true,
          scaleFitMode: 0,
          uniformReference: 1,
          uniformScaleMultiplier: 1,
          keepInFrontOfCamera: false,
          screenViewportPos: [0.5, 0.5],
          useFixedDistance: true,
          distanceToCamera: 2,
          rotateToCamera: false,
          rotation: [0, 0, 0],
        },
      ];
      return fx;
    };

    const cam = mat4.fromTranslation(mat4.create(), [0, 0, 10]);
    const sim1 = simulate(makeQuad());
    sim1.advance(0.1, IDENTITY, undefined, undefined, 1);
    const m1 = mat4.create();
    sim1.placeNodeWorld(1, IDENTITY, cam, m1, 0, 0.1, 1);

    const sim4 = simulate(makeQuad());
    sim4.advance(0.1, IDENTITY, undefined, undefined, 4);
    const m4 = mat4.create();
    sim4.placeNodeWorld(1, IDENTITY, cam, m4, 0, 0.1, 4);

    const s1 = Math.hypot(m1[0], m1[1], m1[2]);
    const s4 = Math.hypot(m4[0], m4[1], m4[2]);
    expect(s4 / s1).toBeCloseTo(4, 4);
  });

  it('coalesces unkeyed NaN channels in partial forceOverLifetime keyframes to 0', () => {
    const fx = effect(
      system({
        emission: {
          rateOverTime: c(0),
          rateOverDistance: c(0),
          bursts: [{ time: 0, count: c(1), cycles: 1, interval: 1, probability: 1 }],
        },
      }),
    );
    fx.animations = [
      {
        clip: 'force',
        rate: 1,
        frames: 2,
        loop: false,
        speed: 1,
        tracks: [{ node: 0, particleSystem: { forceOverLifetime: [5, 5] } }],
      },
    ];
    const sim = simulate(fx);
    run(sim, 0.5, 60);
    const pos = sim.batches[0].instances[PARTICLE_INSTANCE.position + 1];
    expect(Number.isFinite(pos)).toBe(true);
  });
});
