import { Mesh3DComponent } from '@ecs/components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { ParticleRenderComponent } from '@ecs/components/rendering/ParticleRenderComponent';
import { MaterialComponent } from '@ecs/components/rendering/render/MaterialComponent';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import { System } from '@ecs/core/ecs/System';
import { World } from '@ecs/core/ecs/World';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { rgba } from '@ecs/utils/color';
import {
  PARTICLE_INSTANCE,
  PARTICLE_INSTANCE_FLOATS,
  ParticleBatch,
  ParticleRenderMode,
} from '@renderer/frame/types';
import { GeometryFactory } from '@renderer/geometry/GeometryFactory';
import { WebGPUMaterialDescriptor } from '@renderer/material/types';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import { mat4 } from 'gl-matrix';
import type { CameraConfig } from '../app/boot';
import { registerDebugTab } from '../ui/debugPanel';
import {
  LazyAccordion,
  SelectField,
  SliderField,
  SwitchField,
} from '../ui/workbench/ControlFields';
import { useFrameTick } from '../ui/useFrameTick';
import type { PackSourcePool } from '../app/buildPackServices';
import {
  CookedEffectFields,
  createCookedEffect,
  setCookedEffectVisible,
} from './particlesCookedEffect';

// The particle rendering test bench (`?stage=particles`), drawn around and through a few opaque
// objects, in two sections shown one at a time. "Cooked effect" plays an effect of the cooked
// library through the real simulation (particlesCookedEffect.ts). "Stand-in emitters" is one
// batch per render mode from a producer written for this page only: it fills
// ParticleRenderComponent.batches the way the effect simulation does.

export const PARTICLES_CAMERA: CameraConfig = {
  target: [0, 1, 0],
  distance: 13,
  elevationDegrees: 14,
};

type Vec3 = [number, number, number];
type Rgba = [number, number, number, number];

interface Particle {
  position: Vec3;
  velocity: Vec3;
  rotation: Vec3;
  spin: Vec3;
  size: Vec3;
  age: number;
  lifetime: number;
  random: number;
  tint: Rgba;
}

interface EmitterSpec {
  name: string;
  mode: ParticleRenderMode;
  alignment?: ParticleBatch['alignment'];
  capacity: number;
  // Particles per second; a burst emitter emits `burst.count` every `burst.interval` instead
  rate: number;
  burst?: { count: number; interval: number };
  gravity: number;
  material: WebGPUMaterialDescriptor;
  sheetTiles?: [number, number];
  lengthScale?: number;
  velocityScale?: number;
  meshGeometryId?: string;
  spawn(p: Particle, rng: () => number, index: number): void;
  // Color and size at an age fraction, from the particle's spawn values
  overLife(p: Particle, t: number, color: Rgba, size: Vec3): void;
  frame?(p: Particle, t: number): number;
}

// Module scope: the debug tab is rebuilt whenever it is shown, the values must survive it
const settings = {
  section: 'cooked' as 'cooked' | 'standIn',
  billboard: true,
  stretched: true,
  horizontal: true,
  vertical: true,
  mesh: true,
  countScale: 1,
  fireSortingOrder: 0,
  live: 0,
};

const TEXTURE_DISC = 'particle_demo_soft_disc';
const TEXTURE_SHEET = 'particle_demo_sheet_4x4';
const CUBE_GEOMETRY_ID = 'particle_demo_cube';

export async function createParticlesStage(world: World, workers: PackSourcePool): Promise<void> {
  await AssetLoader.loadTextureFromURL(softDiscTexture(), TEXTURE_DISC);
  await AssetLoader.loadTextureFromURL(sheetTexture(), TEXTURE_SHEET);

  createOccluders(world);
  world.addSystem(new DemoEmitterSystem(particles(world), createEmitters()));
  await createCookedEffect(world, [0, -1, 1.2], workers);
  showSection();
  registerDebugTab({
    id: 'particles',
    label: 'Particles',
    render: () => <ParticlesFields world={world} />,
  });
}

function particles(world: World): ParticleRenderComponent {
  const entity = world.createEntity('object');
  entity.setLabel('particles');
  const particles = world.createComponent<ParticleRenderComponent, typeof ParticleRenderComponent>(
    ParticleRenderComponent,
    {},
  );
  entity.addComponent(particles);
  world.addEntity(entity);
  return particles;
}

function showSection(): void {
  setCookedEffectVisible(settings.section === 'cooked');
}

// Opaque objects the particles pass behind and in front of: the depth test shows as clean cuts
// where a particle crosses one, never as a particle drawn over it.
function createOccluders(world: World): void {
  const objects: { type: 'cube' | 'sphere'; position: Vec3; scale: Vec3 }[] = [
    { type: 'cube', position: [-1.5, 0.2, 0.9], scale: [1.4, 2.4, 0.4] },
    { type: 'sphere', position: [2.5, 0.2, 0], scale: [2.2, 2.2, 2.2] },
    { type: 'cube', position: [0, -0.5, -2.5], scale: [6, 1, 0.5] },
  ];
  for (const object of objects) {
    const entity = world.createEntity('object');
    entity.setLabel(`occluder_${object.type}`);
    entity.addComponent(
      world.createComponent(Mesh3DComponent, { descriptor: { type: object.type } }),
    );
    entity.addComponent(
      world.createComponent(Transform3DComponent, {
        position: object.position,
        scale: object.scale,
      }),
    );
    entity.addComponent(world.createComponent(MeshRenderComponent, {}));
    entity.addComponent(
      world.createComponent(MaterialComponent, {
        material: {
          albedo: rgba('#808080'),
          metallic: 0,
          roughness: 0.5,
          emissive: rgba('#000000'),
          emissiveIntensity: 0,
          materialType: 'normal' as const,
        },
      }),
    );
    world.addEntity(entity);
  }
}

function particleMaterial(
  albedoTextureId: string | undefined,
  shaderParams: { intensity?: number; additive?: number; frameBlending?: number },
  doubleSided = true,
): WebGPUMaterialDescriptor {
  return {
    materialType: 'normal',
    customShaderId: 'particle_unlit_shader',
    albedo: { r: 1, g: 1, b: 1, a: 1 },
    metallic: 0,
    roughness: 1,
    emissive: { r: 0, g: 0, b: 0, a: 1 },
    emissiveIntensity: 0,
    albedoTextureId,
    alphaMode: 'blend',
    blendMode: 'premultiplied',
    doubleSided,
    shaderParams,
  };
}

function createEmitters(): EmitterSpec[] {
  return [
    {
      // Fire and smoke: view-facing, rolling sprites, premultiplied alpha (the smoke darkens)
      name: 'billboard',
      mode: 'billboard',
      capacity: 4096,
      rate: 110,
      gravity: 0,
      material: particleMaterial(TEXTURE_DISC, { intensity: 1, additive: 0 }),
      spawn(p, rng) {
        const a = rng() * Math.PI * 2;
        const r = Math.sqrt(rng()) * 0.35;
        set3(p.position, -1.5 + Math.cos(a) * r, -0.8, Math.sin(a) * r);
        set3(p.velocity, (rng() - 0.5) * 0.4, 1.4 + rng() * 0.8, (rng() - 0.5) * 0.4);
        set3(p.rotation, 0, 0, rng() * Math.PI * 2);
        set3(p.spin, 0, 0, (rng() - 0.5) * 2);
        p.lifetime = 1.8 + rng() * 0.8;
      },
      overLife(p, t, color, size) {
        const s = 0.5 + t * 1.4;
        set3(size, s, s, s);
        if (t < 0.35) {
          lerp4(color, [4, 1.6, 0.35, 0.9], [1.6, 0.35, 0.08, 0.75], t / 0.35);
        } else {
          lerp4(color, [0.25, 0.2, 0.18, 0.6], [0.12, 0.12, 0.12, 0], (t - 0.35) / 0.65);
        }
      },
    },
    {
      // Sparks: stretched along the velocity, additive, HDR for the bloom
      name: 'stretched',
      mode: 'stretched',
      capacity: 2048,
      rate: 70,
      gravity: -9.8,
      lengthScale: 1,
      velocityScale: 0.06,
      material: particleMaterial(TEXTURE_DISC, { intensity: 1, additive: 1 }),
      spawn(p, rng) {
        set3(p.position, -1.5, -0.6, 0);
        const a = rng() * Math.PI * 2;
        const spread = 0.35 + rng() * 0.45;
        const speed = 4 + rng() * 3;
        set3(p.velocity, Math.cos(a) * spread * speed, speed, Math.sin(a) * spread * speed);
        set3(p.size, 0.07, 0.07, 0.07);
        p.lifetime = 0.8 + rng() * 0.6;
      },
      overLife(p, t, color, size) {
        set3(size, 0.07, 0.07, 0.07);
        set4(color, 6, 2.8, 0.8, 1 - t);
      },
    },
    {
      // Ground shock rings: flat on the floor, flat-rolled to the travel direction, additive
      name: 'horizontal',
      mode: 'horizontal',
      capacity: 2048,
      rate: 0,
      burst: { count: 48, interval: 1.2 },
      gravity: 0,
      material: particleMaterial(TEXTURE_DISC, { intensity: 1, additive: 1 }),
      spawn(p, rng, index) {
        const a = (index / 48) * Math.PI * 2 + rng() * 0.05;
        set3(p.position, 2.5 + Math.cos(a) * 0.6, -0.98, Math.sin(a) * 0.6);
        set3(p.velocity, Math.cos(a) * 2.6, 0, Math.sin(a) * 2.6);
        // Long axis (quad x) along the travel direction: -Z maps to quad y (particle_expand)
        set3(p.rotation, 0, 0, -a);
        p.lifetime = 1.2;
      },
      overLife(p, t, color, size) {
        set3(size, 0.7, 0.25, 1);
        set4(color, 0.4, 1.6, 3, 1 - t);
      },
    },
    {
      // Upright flames on a circle, turned about Y only, animated through a 4x4 texture sheet
      name: 'vertical',
      mode: 'vertical',
      capacity: 2048,
      rate: 36,
      gravity: 0,
      sheetTiles: [4, 4],
      material: particleMaterial(TEXTURE_SHEET, {
        intensity: 1.5,
        additive: 0.5,
        frameBlending: 1,
      }),
      spawn(p, rng) {
        const a = rng() * Math.PI * 2;
        set3(p.position, Math.cos(a) * 4.2, -0.3, Math.sin(a) * 4.2);
        set3(p.velocity, 0, 0.25, 0);
        p.lifetime = 1.6;
      },
      overLife(p, t, color, size) {
        set3(size, 0.8, 1.4, 1);
        const fade = Math.min(1, t * 6, (1 - t) * 4);
        set4(color, 1.4, 0.9, 0.5, fade);
      },
      frame: (_p, t) => t * 16,
    },
    {
      // Tumbling cubes: mesh particles, world-aligned, rotated about all three axes
      name: 'mesh',
      mode: 'mesh',
      alignment: 'world',
      capacity: 1024,
      rate: 14,
      gravity: -1.5,
      meshGeometryId: CUBE_GEOMETRY_ID,
      material: particleMaterial(undefined, { intensity: 1, additive: 0 }, false),
      spawn(p, rng) {
        set3(p.position, (rng() - 0.5) * 5, 4.5, (rng() - 0.5) * 3);
        set3(p.velocity, (rng() - 0.5) * 0.6, 0, (rng() - 0.5) * 0.6);
        set3(p.rotation, rng() * 6.3, rng() * 6.3, rng() * 6.3);
        set3(p.spin, (rng() - 0.5) * 4, (rng() - 0.5) * 4, (rng() - 0.5) * 4);
        hsv(p.tint, rng(), 0.7, 1);
        p.lifetime = 3.5;
      },
      overLife(p, t, color, size) {
        set3(size, 0.3, 0.3, 0.3);
        set4(color, p.tint[0], p.tint[1], p.tint[2], Math.min(1, (1 - t) * 5));
      },
    },
  ];
}

class Emitter {
  readonly batch: ParticleBatch;
  private particles: Particle[] = [];
  private emitDebt = 0;
  private burstClock = 0;
  private readonly rng: () => number;
  private readonly color: Rgba = [0, 0, 0, 0];
  private readonly size: Vec3 = [0, 0, 0];

  constructor(
    readonly spec: EmitterSpec,
    seed: number,
  ) {
    this.rng = mulberry32(seed);
    this.batch = {
      batchKey: `particles_demo:${spec.name}`,
      entityId: -1,
      materialKey: `particles_demo_mat_${spec.name}`,
      material: spec.material,
      mode: spec.mode,
      meshGeometryId: spec.meshGeometryId,
      meshGeometry: spec.meshGeometryId ? GeometryFactory.createCube() : undefined,
      alignment: spec.alignment ?? 'view',
      pivot: [0, 0, 0],
      flip: [0, 0, 0],
      lengthScale: spec.lengthScale ?? 2,
      velocityScale: spec.velocityScale ?? 0,
      sheetTiles: spec.sheetTiles ?? [1, 1],
      vertexStreams: ['position', 'normal', 'color', 'uv'],
      count: 0,
      instances: new Float32Array(spec.capacity * PARTICLE_INSTANCE_FLOATS),
      sortingOrder: 0,
      sortingFudge: 0,
      center: [0, 0, 0],
      worldMatrix: mat4.create(),
    };
  }

  update(dt: number, countScale: number): void {
    const { spec } = this;
    if (spec.burst) {
      this.burstClock -= dt;
      if (this.burstClock <= 0) {
        this.burstClock += spec.burst.interval;
        const count = Math.round(spec.burst.count * countScale);
        for (let i = 0; i < count; i++) this.emit(Math.round(i / countScale));
      }
    } else {
      this.emitDebt += spec.rate * countScale * dt;
      for (; this.emitDebt >= 1; this.emitDebt--) this.emit(0);
    }

    this.particles = this.particles.filter((p) => (p.age += dt) < p.lifetime);
    for (const p of this.particles) {
      p.velocity[1] += spec.gravity * dt;
      for (let i = 0; i < 3; i++) {
        p.position[i] += p.velocity[i] * dt;
        p.rotation[i] += p.spin[i] * dt;
      }
    }
    this.write();
  }

  private emit(index: number): void {
    if (this.particles.length >= this.spec.capacity) return;
    const p: Particle = {
      position: [0, 0, 0],
      velocity: [0, 0, 0],
      rotation: [0, 0, 0],
      spin: [0, 0, 0],
      size: [1, 1, 1],
      age: 0,
      lifetime: 1,
      random: this.rng(),
      tint: [1, 1, 1, 1],
    };
    this.spec.spawn(p, this.rng, index);
    this.particles.push(p);
  }

  private write(): void {
    const { batch, spec, color, size } = this;
    const out = batch.instances;
    const center: Vec3 = [0, 0, 0];
    this.particles.forEach((p, i) => {
      const t = p.age / p.lifetime;
      spec.overLife(p, t, color, size);
      const base = i * PARTICLE_INSTANCE_FLOATS;
      out.set(p.position, base + PARTICLE_INSTANCE.position);
      out.set(size, base + PARTICLE_INSTANCE.size);
      out.set(p.rotation, base + PARTICLE_INSTANCE.rotation);
      out[base + PARTICLE_INSTANCE.agePercent] = t;
      out.set(color, base + PARTICLE_INSTANCE.color);
      out.set(p.velocity, base + PARTICLE_INSTANCE.velocity);
      out[base + PARTICLE_INSTANCE.frame] = spec.frame?.(p, t) ?? 0;
      out[base + PARTICLE_INSTANCE.random] = p.random;
      for (let k = 0; k < 3; k++) center[k] += p.position[k];
    });
    batch.count = this.particles.length;
    const n = Math.max(1, batch.count);
    batch.center = [center[0] / n, center[1] / n, center[2] / n];
  }
}

class DemoEmitterSystem extends System {
  private readonly emitters: Emitter[];

  constructor(
    private readonly target: ParticleRenderComponent,
    specs: EmitterSpec[],
  ) {
    // A stand-in producer: it runs where the effect simulation does, after the pose and before
    // the render system gathers the batches
    super('ParticleDemoEmitterSystem', SystemPriorities.PARTICLES, 'render');
    this.emitters = specs.map((spec, i) => new Emitter(spec, 0x9e3779b9 ^ (i + 1)));
  }

  update(deltaTime: number): void {
    this.target.visible = settings.section === 'standIn';
    if (!this.target.visible) return;
    const dt = Math.min(deltaTime, 1 / 20);
    let live = 0;
    this.target.batches = [];
    for (const emitter of this.emitters) {
      if (!settings[emitter.spec.mode]) continue;
      emitter.update(dt, settings.countScale);
      if (emitter.spec.mode === 'billboard') {
        emitter.batch.sortingOrder = settings.fireSortingOrder;
      }
      live += emitter.batch.count;
      this.target.batches.push(emitter.batch);
    }
    settings.live = live;
  }
}

const RENDER_MODES = [
  ['billboard', 'billboard (fire)'],
  ['stretched', 'stretched (sparks)'],
  ['horizontal', 'horizontal (rings)'],
  ['vertical', 'vertical (sheet)'],
  ['mesh', 'mesh (cubes)'],
] as const;

function ParticlesFields({ world }: { world: World }) {
  // The live count moves on its own
  const bump = useFrameTick();
  return (
    <div className="hgrp-field-list">
      <SelectField
        label="show"
        value={settings.section}
        options={[
          { value: 'cooked', label: 'cooked effect' },
          { value: 'standIn', label: 'stand-in emitters' },
        ]}
        onValueChange={(value) => {
          settings.section = value as typeof settings.section;
          showSection();
          bump();
        }}
      />
      <LazyAccordion
        sections={[
          {
            id: 'cooked',
            title: 'Cooked effect',
            defaultOpen: true,
            render: () => <CookedEffectFields world={world} />,
          },
          {
            id: 'standIn',
            title: 'Stand-in emitters',
            render: () => (
              <div className="hgrp-field-list">
                {RENDER_MODES.map(([mode, label]) => (
                  <SwitchField
                    key={mode}
                    label={label}
                    checked={settings[mode]}
                    onCheckedChange={(checked) => {
                      settings[mode] = checked;
                      bump();
                    }}
                  />
                ))}
                <SliderField
                  label="count x"
                  value={settings.countScale}
                  min={0.1}
                  max={8}
                  step={0.1}
                  onChange={(value) => {
                    settings.countScale = value;
                    bump();
                  }}
                />
                <SliderField
                  label="fire sortingOrder"
                  value={settings.fireSortingOrder}
                  min={-2}
                  max={2}
                  step={1}
                  onChange={(value) => {
                    settings.fireSortingOrder = value;
                    bump();
                  }}
                />
                <div className="hgrp-readout-pill">live particles: {settings.live}</div>
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}

// A white disc with a smooth alpha falloff
function softDiscTexture(): string {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.4, 'rgba(255,255,255,0.6)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  return canvas.toDataURL();
}

// A 4x4 sheet, frames row by row from the top-left: a flame tongue that grows then shrinks,
// with the frame number in the corner so a wrong cell order is readable on screen.
function sheetTexture(): string {
  const cell = 64;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = cell * 4;
  const ctx = canvas.getContext('2d')!;
  for (let frame = 0; frame < 16; frame++) {
    const x = (frame % 4) * cell;
    const y = Math.floor(frame / 4) * cell;
    const h = Math.sin(((frame + 0.5) / 16) * Math.PI);
    const gradient = ctx.createRadialGradient(
      x + cell / 2,
      y + cell * 0.8,
      0,
      x + cell / 2,
      y + cell * 0.8,
      cell * 0.45,
    );
    gradient.addColorStop(0, 'rgba(255,255,255,1)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.save();
    // The tongue scales up to 1.8x tall: without the clip it spills into the cell above
    ctx.beginPath();
    ctx.rect(x, y, cell, cell);
    ctx.clip();
    ctx.translate(x + cell / 2, y + cell * 0.8);
    ctx.scale(0.5 + 0.3 * h, 0.4 + 1.4 * h);
    ctx.translate(-(x + cell / 2), -(y + cell * 0.8));
    ctx.fillStyle = gradient;
    ctx.fillRect(x, y, cell, cell);
    ctx.restore();
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.font = '12px monospace';
    ctx.fillText(String(frame), x + 3, y + 13);
  }
  return canvas.toDataURL();
}

function set3(v: Vec3, x: number, y: number, z: number): void {
  v[0] = x;
  v[1] = y;
  v[2] = z;
}

function set4(v: Rgba, x: number, y: number, z: number, w: number): void {
  v[0] = x;
  v[1] = y;
  v[2] = z;
  v[3] = w;
}

function lerp4(out: Rgba, a: Rgba, b: Rgba, t: number): void {
  for (let i = 0; i < 4; i++) out[i] = a[i] + (b[i] - a[i]) * t;
}

function hsv(out: Rgba, h: number, s: number, v: number): void {
  const f = (n: number) => {
    const k = (n + h * 6) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  set4(out, f(5), f(3), f(1), 1);
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
