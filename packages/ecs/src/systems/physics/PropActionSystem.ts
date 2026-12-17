import { HUMAN_BONES } from '@animation/humanoid/humanoid';
import { Physics } from '@physics';
import { mat4, vec3 } from 'gl-matrix';
import { CastEffectsComponent } from '../../components/combat/CastEffectsComponent';
import { AirWaveComponent } from '../../components/physics/AirWaveComponent';
import { ForceFieldComponent } from '../../components/physics/ForceFieldComponent';
import { WaveComponent, waveFront, waveSpeed } from '../../components/physics/WaveComponent';
import { VortexComponent } from '../../components/physics/VortexComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { WakeEmitterComponent } from '../../components/physics/WakeEmitterComponent';
import { WindMotorComponent } from '../../components/physics/WindMotorComponent';
import { dealtSince, WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import {
  forceFieldActs,
  forceFieldRegion,
  forceFieldSource,
} from '../../entities/areaEffects/forceField';
import { resolveGLTFModel } from '../animation/skeletonModel';
import type { AirSource } from './propAir';
import type {
  AirWaveInput,
  BlastInput,
  HoldInput,
  KickInput,
  SweepInput,
  VortexInput,
  WindInput,
} from './props/protocol';

/**
 * What acts on the loose props this frame, for the prop simulation (PropWorldSystem): the moving
 * air — every wake point at its velocity since the last frame — the blast waves running, the
 * kicks dealt, the blades sweeping and the vortices turning, the force fields they lie in, and the
 * sweep strikes going on.
 */
export interface PropFrameActions {
  sources: AirSource[];
  blasts: BlastInput[];
  kicks: KickInput[];
  sweeps: SweepInput[];
  holds: HoldInput[];
  airWaves: AirWaveInput[];
  vortices: VortexInput[];
  winds: WindInput[];
  strikes: number[];
}

/**
 * Gathers what acts on the loose props this frame (PropFrameActions) from the frame's final
 * poses, what the casts and moves did to the world (WorldActionsComponent: the wakes' air, each
 * kick and blade sweep dealt since the last frame) and what is in it now: the force fields laid
 * in it (ForceFieldComponent), the air waves flying (AirWaveComponent), the vortices turning
 * (VortexComponent), the winds blowing (WindMotorComponent) and the waves through the air running
 * (WaveComponent).
 */
export class PropActionSystem extends System {
  static readonly systemName = 'PropActionSystem';

  readonly actions: PropFrameActions = {
    sources: [],
    blasts: [],
    kicks: [],
    sweeps: [],
    holds: [],
    airWaves: [],
    vortices: [],
    winds: [],
    strikes: [],
  };
  // The serial of the last action of each scene's actions dealt to the props
  private readonly taken = new WeakMap<WorldActionsComponent, number>();
  private readonly placement = mat4.create();
  private readonly point = vec3.create();

  constructor() {
    super(PropActionSystem.systemName, SystemPriorities.PROP_ACTIONS, 'render');
  }

  update(deltaTime: number): void {
    this.gatherWakes(deltaTime);
    this.gatherCasts();
    this.gatherFields();
    this.gatherAirWaves();
    this.gatherVortices();
    this.gatherWinds();
    this.gatherBlasts();
  }

  // The waves through the air running now: how far each has run, and how its air moves there
  private gatherBlasts(): void {
    const { blasts } = this.actions;
    blasts.length = 0;
    const unit =
      this.world
        .getEntitiesWithComponents([WorldActionsComponent])[0]
        ?.tryGetComponent(WorldActionsComponent)?.unit ?? 1;
    for (const entity of this.world.getEntitiesWithComponents([
      WaveComponent,
      Transform3DComponent,
    ])) {
      const wave = entity.getComponent<WaveComponent>(WaveComponent.componentName);
      if (wave.medium !== 'air') continue;
      const { position } = entity.getComponent<Transform3DComponent>(
        Transform3DComponent.componentName,
      );
      const front = waveFront(wave);
      blasts.push({
        center: [position[0], position[1], position[2]],
        front: front * unit,
        width: wave.law.width * unit,
        peak: waveSpeed(wave) * unit,
        depth: Physics.Wave.depth(wave.law, front) * unit,
      });
    }
  }

  // The vortices turning now: the air they turn
  private gatherVortices(): void {
    const { vortices } = this.actions;
    vortices.length = 0;
    const unit =
      this.world
        .getEntitiesWithComponents([WorldActionsComponent])[0]
        ?.tryGetComponent(WorldActionsComponent)?.unit ?? 1;
    for (const entity of this.world.getEntitiesWithComponents([
      VortexComponent,
      Transform3DComponent,
    ])) {
      const vortex = entity.getComponent<VortexComponent>(VortexComponent.componentName);
      if (vortex.age.length === 0) continue;
      const { position } = entity.getComponent<Transform3DComponent>(
        Transform3DComponent.componentName,
      );
      vortices.push({
        anchor: [position[0], position[1], position[2]],
        root: [...vortex.root],
        tip: [...vortex.tip],
        circulation: [...vortex.circulation],
        core: [...vortex.core],
        age: [...vortex.age],
        unit,
      });
    }
  }

  // The winds running now: the air their motors move
  private gatherWinds(): void {
    const { winds } = this.actions;
    winds.length = 0;
    const unit =
      this.world
        .getEntitiesWithComponents([WorldActionsComponent])[0]
        ?.tryGetComponent(WorldActionsComponent)?.unit ?? 1;
    for (const entity of this.world.getEntitiesWithComponents([
      WindMotorComponent,
      Transform3DComponent,
    ])) {
      const { motor, forward } = entity.getComponent<WindMotorComponent>(
        WindMotorComponent.componentName,
      );
      const { position } = entity.getComponent<Transform3DComponent>(
        Transform3DComponent.componentName,
      );
      winds.push({
        at: [position[0], position[1], position[2]],
        forward: [forward[0], forward[1]],
        motor: Physics.Wind.scaled(motor, unit),
      });
    }
  }

  // The air blades flying now: the air of their crescents
  private gatherAirWaves(): void {
    const { airWaves } = this.actions;
    airWaves.length = 0;
    const unit =
      this.world
        .getEntitiesWithComponents([WorldActionsComponent])[0]
        ?.tryGetComponent(WorldActionsComponent)?.unit ?? 1;
    for (const entity of this.world.getEntitiesWithComponents([
      AirWaveComponent,
      Transform3DComponent,
    ])) {
      const wave = entity.getComponent<AirWaveComponent>(AirWaveComponent.componentName);
      const { position } = entity.getComponent<Transform3DComponent>(
        Transform3DComponent.componentName,
      );
      const { velocity: v, moved } = wave;
      airWaves.push({
        anchor: [position[0], position[1], position[2]],
        arc: Array.from(wave.arc, (value) => value * unit),
        radii: Array.from(wave.radii, (value) => value * unit),
        velocity: [v[0] * unit, v[1] * unit, v[2] * unit],
        moved: [moved[0] * unit, moved[1] * unit, moved[2] * unit],
      });
    }
  }

  // What the casts and moves did to the world since the last frame
  private gatherCasts(): void {
    const { kicks, sweeps, strikes } = this.actions;
    kicks.length = 0;
    sweeps.length = 0;
    strikes.length = 0;
    const world = this.world
      .getEntitiesWithComponents([WorldActionsComponent])[0]
      ?.tryGetComponent(WorldActionsComponent);
    if (!world) return;
    const { unit } = world;
    strikes.push(...world.sweeping);
    // A record not read before is read from now on: what was dealt before is not the props'
    for (const action of dealtSince(world, this.taken.get(world) ?? world.serial)) {
      switch (action.kind) {
        case 'kick': {
          const v = action.velocity;
          kicks.push({
            region: structuredClone(action.shape),
            velocity:
              'to' in v
                ? {
                    to: [...v.to],
                    rise: v.rise * unit,
                    gravity: Physics.const.GRAVITY * unit,
                  }
                : 'away' in v
                  ? { from: [...v.from], away: v.away * unit, up: v.up * unit }
                  : [v[0] * unit, v[1] * unit, v[2] * unit],
            spread: action.spread,
            ballistic: action.ballistic,
            ...(action.jolt && {
              jolt: { outward: action.jolt.outward, center: [...action.jolt.center] },
            }),
          });
          break;
        }
        case 'sweep':
          sweeps.push({
            strike: action.strike,
            mass: action.mass,
            tier: action.tier,
            before: action.before,
            from: action.from,
            to: action.to,
            radius: action.radius,
            dt: action.dt,
          });
          break;
        case 'blast':
        case 'vortex':
        case 'push':
        case 'drag':
        case 'blow':
        case 'shatter':
          break;
      }
    }
    this.taken.set(world, world.serial);
  }

  // The force fields laid in the world: what they hold on the props in them this frame
  private gatherFields(): void {
    const { holds } = this.actions;
    holds.length = 0;
    const unit =
      this.world
        .getEntitiesWithComponents([WorldActionsComponent])[0]
        ?.tryGetComponent(WorldActionsComponent)?.unit ?? 1;
    for (const entity of this.world.getEntitiesWithComponents([
      ForceFieldComponent,
      Transform3DComponent,
    ])) {
      if (!forceFieldActs(entity)) continue;
      const field = entity.getComponent<ForceFieldComponent>(ForceFieldComponent.componentName);
      holds.push({
        region: forceFieldRegion(entity),
        law: Physics.Field.scaled(field.law, unit),
        at: forceFieldSource(entity),
        damping: field.damping,
      });
    }
  }

  // The air sources of this frame: every wake point, moving at its velocity since the last one
  private gatherWakes(deltaTime: number): void {
    const sources = this.actions.sources;
    let used = 0;
    for (const entity of this.world.getEntitiesWithComponents([
      WakeEmitterComponent,
      Transform3DComponent,
    ])) {
      const wake = entity.getComponent<WakeEmitterComponent>(WakeEmitterComponent.componentName);
      // What is not drawn (a weapon put away) moves no air, nor a weapon that is not swung
      if (!drawn(entity) || !this.stirring(wake)) {
        wake.primed = false;
        continue;
      }
      const world = entity
        .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
        .getWorldMatrix(this.placement);
      const scale = Math.hypot(world[0], world[1], world[2]);
      const nodes = this.nodesOf(entity, wake);
      const pose = entity.tryGetComponent(SkeletonComponent)?.worldMatrices;
      wake.points.forEach((point, i) => {
        const at = vec3.copy(this.point, point.local);
        if (point.bone || point.node !== undefined) {
          const node = point.node ?? nodes?.[i] ?? -1;
          if (node < 0 || !pose) return;
          vec3.transformMat4(at, at, pose.subarray(node * 16, node * 16 + 16));
        }
        vec3.transformMat4(at, at, world);
        const previous = wake.previous.subarray(i * 3, i * 3 + 3);
        if (wake.primed && deltaTime > 0) {
          const source = (sources[used++] ??= {
            center: vec3.create(),
            radius: 0,
            velocity: vec3.create(),
          });
          vec3.copy(source.center, at);
          source.radius = point.radius * scale;
          vec3.subtract(source.velocity, at, previous);
          vec3.scale(source.velocity, source.velocity, 1 / deltaTime);
        }
        previous.set(at);
      });
      wake.primed = true;
    }
    sources.length = used;
  }

  private stirring(wake: WakeEmitterComponent): boolean {
    if (wake.striker === undefined) return true;
    const casts = this.world.getEntityById(wake.striker)?.tryGetComponent(CastEffectsComponent);
    return casts?.active.some((move) => move.effect.kind === 'sweep') ?? false;
  }

  // The skeleton nodes of a wake's bone points (-1 for none), from its model's humanoid binding
  private nodesOf(entity: Entity, wake: WakeEmitterComponent): Int32Array | undefined {
    if (!wake.points.some((point) => point.bone)) return undefined;
    const model = resolveGLTFModel(entity);
    const binding = model?.humanoid;
    if (!model || !binding) return undefined;
    return (wake.nodes ??= Int32Array.from(wake.points, (point) => {
      if (!point.bone) return -1;
      const rig = binding.rig.bones[HUMAN_BONES.indexOf(point.bone)];
      return rig >= 0 ? binding.nodes[rig] : -1;
    }));
  }
}

// Whether the entity is drawn: one with nothing to draw counts as drawn
function drawn(entity: Entity): boolean {
  return entity.tryGetComponent(MeshRenderComponent)?.visible !== false;
}
