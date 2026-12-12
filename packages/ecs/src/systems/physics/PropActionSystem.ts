import { HUMAN_BONES } from '@animation/humanoid/humanoid';
import { mat4, vec3 } from 'gl-matrix';
import { CastEffectsComponent } from '../../components/combat/CastEffectsComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { WakeEmitterComponent } from '../../components/physics/WakeEmitterComponent';
import { dealtSince, WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { resolveGLTFModel } from '../animation/skeletonModel';
import type { AirSource } from './propAir';
import type { BlastInput, HoldInput, KickInput, PullInput, SweepInput } from './props/protocol';

// m/s: how fast a blast's front runs out along the ground, and the air speed its wave ends at
const BLAST_FRONT = 12;
const BLAST_STILL = 1;
// The most of the way to its axis a draw throws what it reaches
const DRAW_SHARE = 0.85;

/**
 * What acts on the loose props this frame, for the prop simulation (PropWorldSystem): the moving
 * air — every wake point at its velocity since the last frame — the blasts set off, the pulls
 * and the kicks dealt, the blades sweeping, what the casts hold on them, and the moves going on.
 */
export interface PropFrameActions {
  sources: AirSource[];
  blasts: BlastInput[];
  pulls: PullInput[];
  kicks: KickInput[];
  sweeps: SweepInput[];
  holds: HoldInput[];
  strikes: number[];
}

/**
 * Gathers what acts on the loose props this frame (PropFrameActions) from the frame's final
 * poses and what the casts and moves did to the world (WorldActionsComponent): the wakes' air,
 * each blast, kick and blade sweep dealt since the last frame, a draw as a pull when it begins,
 * and the held accelerations and dampings.
 */
export class PropActionSystem extends System {
  static readonly systemName = 'PropActionSystem';

  readonly actions: PropFrameActions = {
    sources: [],
    blasts: [],
    pulls: [],
    kicks: [],
    sweeps: [],
    holds: [],
    strikes: [],
  };
  // The serial of the last action of each scene's actions dealt to the props
  private readonly taken = new WeakMap<WorldActionsComponent, number>();
  // The draws already thrown as pulls, while their moves go on
  private pulled = new Set<number>();
  private readonly bones = new WeakMap<WakeEmitterComponent, Int32Array>();
  private readonly placement = mat4.create();
  private readonly point = vec3.create();

  constructor() {
    super(PropActionSystem.systemName, SystemPriorities.PROP_ACTIONS, 'render');
  }

  update(deltaTime: number): void {
    this.gatherWakes(deltaTime);
    this.gatherCasts();
  }

  // What the casts and moves did to the world since the last frame and hold on it now
  private gatherCasts(): void {
    const { blasts, pulls, kicks, sweeps, holds, strikes } = this.actions;
    blasts.length = 0;
    pulls.length = 0;
    kicks.length = 0;
    sweeps.length = 0;
    holds.length = 0;
    strikes.length = 0;
    const world = this.world
      .getEntitiesWithComponents([WorldActionsComponent])[0]
      ?.tryGetComponent(WorldActionsComponent);
    if (!world) return;
    const { unit } = world;
    strikes.push(...world.live);
    for (const action of dealtSince(world, this.taken.get(world) ?? 0)) {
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
          const { base, radius, height } = action.shape;
          const v = action.velocity;
          kicks.push({
            base: [...base],
            radius,
            height,
            velocity: [v[0] * unit, v[1] * unit, v[2] * unit],
          });
          break;
        }
        case 'sweep':
          sweeps.push({
            strike: action.move,
            transfer: action.transfer,
            lift: action.lift,
            before: action.before,
            from: action.from,
            to: action.to,
            radius: action.radius,
            dt: action.dt,
          });
          break;
        case 'push':
          break;
      }
    }
    this.taken.set(world, world.serial);
    const pulling = new Set<number>();
    for (const action of world.held) {
      const { base, radius, height } = action.shape;
      switch (action.kind) {
        case 'draw': {
          pulling.add(action.move);
          if (this.pulled.has(action.move)) break;
          // What the draw would carry in over its time, thrown at once
          const seconds = Number.isFinite(action.seconds) ? action.seconds : 1;
          pulls.push({
            center: [...base],
            radius,
            share: Math.min(DRAW_SHARE, (action.speed * unit * seconds) / radius),
            flight: seconds,
          });
          break;
        }
        case 'accelerate': {
          const a = action.acceleration;
          holds.push({
            base: [...base],
            radius,
            height,
            acceleration: [a[0] * unit, a[1] * unit, a[2] * unit],
            rate: 0,
          });
          break;
        }
        case 'damp':
          holds.push({
            base: [...base],
            radius,
            height,
            acceleration: [0, 0, 0],
            rate: action.rate,
          });
          break;
      }
    }
    this.pulled = pulling;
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
        if (point.bone) {
          const node = nodes?.[i] ?? -1;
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
    let nodes = this.bones.get(wake);
    if (!nodes) {
      nodes = Int32Array.from(wake.points, (point) => {
        if (!point.bone) return -1;
        const rig = binding.rig.bones[HUMAN_BONES.indexOf(point.bone)];
        return rig >= 0 ? binding.nodes[rig] : -1;
      });
      this.bones.set(wake, nodes);
    }
    return nodes;
  }
}

// Whether the entity is drawn: one with nothing to draw counts as drawn
function drawn(entity: Entity): boolean {
  return entity.tryGetComponent(MeshRenderComponent)?.visible !== false;
}
