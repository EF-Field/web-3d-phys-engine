import { HUMAN_BONES } from '@animation/humanoid/humanoid';
import { Physics } from '@physics';
import { mat4, vec3 } from 'gl-matrix';
import { CastEffectsComponent } from '../../components/combat/CastEffectsComponent';
import { AirWaveComponent } from '../../components/physics/AirWaveComponent';
import { ForceFieldComponent } from '../../components/physics/ForceFieldComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { WakeEmitterComponent } from '../../components/physics/WakeEmitterComponent';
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
} from './props/protocol';

// m/s: how fast a blast's front runs out along the ground, and the air speed its wave ends at
const BLAST_FRONT = 12;
const BLAST_STILL = 1;

/**
 * What acts on the loose props this frame, for the prop simulation (PropWorldSystem): the moving
 * air — every wake point at its velocity since the last frame — the blasts set off, the kicks
 * dealt, the blades sweeping and the vortices they shed, the force fields they lie in, and the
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
  strikes: number[];
}

/**
 * Gathers what acts on the loose props this frame (PropFrameActions) from the frame's final
 * poses, what the casts and moves did to the world (WorldActionsComponent: the wakes' air, each
 * blast, kick and blade sweep dealt since the last frame) and the force fields laid in it
 * (ForceFieldComponent), and the air waves flying in it (AirWaveComponent).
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
  }

  // The air waves flying now: the air of their tubes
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
      const v = wave.velocity;
      airWaves.push({
        anchor: [position[0], position[1], position[2]],
        arc: Array.from(wave.arc, (value) => value * unit),
        radius: wave.radius * unit,
        velocity: [v[0] * unit, v[1] * unit, v[2] * unit],
      });
    }
  }

  // What the casts and moves did to the world since the last frame
  private gatherCasts(): void {
    const { blasts, kicks, sweeps, vortices, strikes } = this.actions;
    blasts.length = 0;
    kicks.length = 0;
    sweeps.length = 0;
    vortices.length = 0;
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
        case 'blast': {
          const { base, radius } = action.shape;
          blasts.push({
            center: [...base],
            width: radius,
            peak: action.speed * unit,
            speed: BLAST_FRONT * unit,
            reach: (radius * action.speed) / BLAST_STILL,
          });
          break;
        }
        case 'kick': {
          const v = action.velocity;
          kicks.push({
            region: structuredClone(action.shape),
            velocity: [v[0] * unit, v[1] * unit, v[2] * unit],
            spread: action.spread,
            ballistic: action.ballistic,
            ...(action.jolt && { jolt: { ...action.jolt } }),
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
        case 'vortex':
          vortices.push({
            loop: action.loop.map((p) => [p[0], p[1], p[2]]) as VortexInput['loop'],
            circulation: action.circulation,
            core: action.core,
            unit,
          });
          break;
        case 'push':
        case 'airWave':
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
