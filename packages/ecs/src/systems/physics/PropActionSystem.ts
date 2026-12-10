import { HUMAN_BONES } from '@animation/humanoid/humanoid';
import { mat4, vec3 } from 'gl-matrix';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { WakeEmitterComponent } from '../../components/physics/WakeEmitterComponent';
import {
  type PropStrike,
  PropStrikesComponent,
  type StrikeCenter,
} from '../../components/combat/PropStrikesComponent';
import { SpawnedHostComponent } from '../../components/combat/SpawnedHostComponent';
import { WeaponBladeComponent } from '../../components/combat/WeaponBladeComponent';
import { SkillSpawnsComponent } from '../../components/combat/SkillSpawnsComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import type { Vec3 } from '../../types/types';
import { resolveGLTFModel } from '../animation/skeletonModel';
import { CollisionWorldSystem } from './CollisionWorldSystem';
import type { AirSource } from './propAir';
import type { BlastInput, PullInput, SweepInput } from './props/protocol';

const DOWN: Vec3 = [0, -1, 0];
// Metres: how near the ground a blast's center lies for its wave to run along it
const GROUND_PROBE = 0.5;

/**
 * What acts on the loose props this frame, for the prop simulation (PropWorldSystem): the moving
 * air — every wake point at its velocity since the last frame — the blasts set off, the pulls
 * dealt, the blades sweeping, and the sweep strikes going on.
 */
export interface PropFrameActions {
  sources: AirSource[];
  blasts: BlastInput[];
  pulls: PullInput[];
  sweeps: SweepInput[];
  strikes: number[];
}

/**
 * Gathers what acts on the loose props this frame (PropFrameActions) from the frame's final
 * poses: the wakes' air, the strikes the casts open (a pull or a blast is dealt once) and the
 * blades of the sweeps going on.
 */
export class PropActionSystem extends System {
  static readonly systemName = 'PropActionSystem';

  readonly actions: PropFrameActions = {
    sources: [],
    blasts: [],
    pulls: [],
    sweeps: [],
    strikes: [],
  };
  // Each strike's id, for the simulation to tell them apart
  private readonly strikeIds = new WeakMap<PropStrike, number>();
  private nextStrike = 0;
  private readonly bones = new WeakMap<WakeEmitterComponent, Int32Array>();
  private readonly placement = mat4.create();
  private readonly point = vec3.create();

  constructor() {
    super(PropActionSystem.systemName, SystemPriorities.PROP_ACTIONS, 'render');
  }

  update(deltaTime: number): void {
    const collision = this.world.getSystem<CollisionWorldSystem>(
      CollisionWorldSystem.systemName,
      this.priority,
    );
    this.gatherWakes(deltaTime);
    this.strike(collision);
    this.sweep(deltaTime);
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
      // What is not drawn (a weapon put away) moves no air
      if (!drawn(entity)) {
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

  // Deals the one-off strikes the casts opened: a pull, a blast's wave set off
  private strike(collision: CollisionWorldSystem | null): void {
    this.actions.pulls.length = 0;
    this.actions.blasts.length = 0;
    if (!collision) return;
    for (const caster of this.world.getEntitiesWithComponents([
      PropStrikesComponent,
      Transform3DComponent,
    ])) {
      const strikes = caster.getComponent<PropStrikesComponent>(PropStrikesComponent.componentName);
      for (const strike of strikes.active) {
        const effect = strike.effect;
        if (effect.kind === 'sweep' || strike.dealt) continue;
        strike.dealt = true;
        const placement = caster
          .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
          .getWorldMatrix(this.placement);
        const scale = Math.hypot(placement[0], placement[1], placement[2]);
        // A center the cast has not found: the strike lands nowhere
        const center = this.centerOf(caster, effect.center);
        if (!center) continue;
        if (effect.kind === 'blast') {
          // A blast runs along the ground: an impact in the air sets none off
          const probe = GROUND_PROBE * scale;
          const above: Vec3 = [center[0], center[1] + probe, center[2]];
          if (!collision.castGround(above, DOWN, 2 * probe)) continue;
          this.actions.blasts.push({
            center: [center[0], center[1], center[2]],
            width: effect.width * scale,
            peak: effect.peak * scale,
            speed: effect.speed * scale,
            reach: effect.reach * scale,
          });
          continue;
        }
        this.actions.pulls.push({
          center: [center[0], center[1], center[2]],
          radius: effect.radius * scale,
          share: effect.share,
          flight: effect.flight,
        });
      }
    }
  }

  // The sweeps of the blades whose wielders have one on, between the blade's ends last frame and
  // now
  private sweep(deltaTime: number): void {
    this.actions.sweeps.length = 0;
    this.actions.strikes.length = 0;
    for (const entity of this.world.getEntitiesWithComponents([
      WeaponBladeComponent,
      Transform3DComponent,
    ])) {
      const blade = entity.getComponent<WeaponBladeComponent>(WeaponBladeComponent.componentName);
      const placement = entity
        .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
        .getWorldMatrix(this.placement);
      const from = vec3.transformMat4(vec3.create(), blade.from, placement);
      const to = vec3.transformMat4(vec3.create(), blade.to, placement);
      const shown = drawn(entity);
      const strikes = this.world.getEntityById(blade.host)?.tryGetComponent(PropStrikesComponent);
      const sweeping = strikes?.active.filter((strike) => strike.effect.kind === 'sweep') ?? [];
      for (const strike of sweeping) this.actions.strikes.push(this.idOf(strike));
      if (shown && blade.primed && deltaTime > 0 && sweeping.length > 0) {
        const scale = Math.hypot(placement[0], placement[1], placement[2]);
        const p = blade.previous;
        for (const strike of sweeping) {
          if (strike.effect.kind !== 'sweep') continue;
          this.actions.sweeps.push({
            strike: this.idOf(strike),
            transfer: strike.effect.transfer,
            lift: strike.effect.lift,
            before: [p[0], p[1], p[2], p[3], p[4], p[5]],
            from: [from[0], from[1], from[2]],
            to: [to[0], to[1], to[2]],
            radius: blade.radius * scale,
            dt: deltaTime,
          });
        }
      }
      blade.previous.set(from, 0);
      blade.previous.set(to, 3);
      blade.primed = shown;
    }
  }

  private idOf(strike: PropStrike): number {
    let id = this.strikeIds.get(strike);
    if (id === undefined) this.strikeIds.set(strike, (id = this.nextStrike++));
    return id;
  }

  // Where a strike centers: the caster, the entity its cast spawned last, or the first target its
  // cast keeps under a context name; undefined when the context names nothing there is
  private centerOf(caster: Entity, center: StrikeCenter): vec3 | undefined {
    let from: Entity | undefined = caster;
    if (center === 'spawned') {
      for (const spawned of this.world.getEntitiesWithComponents([
        SpawnedHostComponent,
        Transform3DComponent,
      ])) {
        const host = spawned.getComponent<SpawnedHostComponent>(SpawnedHostComponent.componentName);
        if (host.owner === caster.id && (from === caster || spawned.numericId > from!.numericId)) {
          from = spawned;
        }
      }
    } else if (typeof center === 'object') {
      const [first] =
        caster.tryGetComponent(SkillSpawnsComponent)?.context.get(center.context) ?? [];
      if (!first) return undefined;
      if ('point' in first) return vec3.clone(first.point);
      from = this.world.getEntityById(first.entity);
    }
    const placement = from?.tryGetComponent(Transform3DComponent)?.getWorldMatrix(this.placement);
    return placement && mat4.getTranslation(vec3.create(), placement);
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
