import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { entityTimeScale } from '../combat/TimeDilationSystem';
import { ParticleEffectComponent } from '../../components/rendering/ParticleEffectComponent';
import { ParticleRenderComponent } from '../../components/rendering/ParticleRenderComponent';
import { RootFrameComponent } from '../../components/rendering/RootFrameComponent';
import { VisibilityParentComponent } from '../../components/rendering/VisibilityParentComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { ActiveCameraTag } from '../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../components/rendering/camera/Camera3DComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { mat4, vec3 } from 'gl-matrix';
import { resolveGLTFModel } from '../animation/skeletonModel';
import { freeClockTime } from './freeClock';
import { HostEmitterPoses } from './particles/hostEmitterPoses';
import { ParticleEffectSimulation } from './particles/ParticleEffectSimulation';

/**
 * Simulates every particle effect and hands its batches to the renderer. Runs after the pose
 * (SkeletonPoseSystem) and the sockets (SocketSystem) have placed the frame's transforms, so a
 * socketed effect emits from where its node is drawn, and before WebGPURenderSystem gathers
 * the ParticleRenderComponent batches.
 */
export class ParticleSimulationSystem extends System {
  private readonly camera = vec3.create();
  private readonly identity = mat4.create();
  private readonly root = mat4.create();
  private readonly emitterHostWorld = mat4.create();
  private readonly hostWorld = mat4.create();
  private readonly poses = new HostEmitterPoses();

  constructor() {
    super('ParticleSimulationSystem', SystemPriorities.PARTICLES, 'render');
  }

  update(deltaTime: number): void {
    const effects = this.world.getEntitiesWithComponents([
      ParticleEffectComponent,
      ParticleRenderComponent,
    ]);
    if (effects.length === 0) return;
    const camera = this.cameraPosition();
    const done: Entity[] = [];

    for (const entity of effects) {
      const fx = entity.getComponent<ParticleEffectComponent>(
        ParticleEffectComponent.componentName,
      );
      const render = entity.getComponent<ParticleRenderComponent>(
        ParticleRenderComponent.componentName,
      );
      if (!fx.simulation) {
        fx.simulation = new ParticleEffectSimulation(
          fx.effect,
          fx.resources,
          entity.id,
          entity.numericId,
        );
      }
      render.batches = fx.simulation.batches;

      let target: number;
      if (fx.clock.kind === 'free') {
        const step = deltaTime * entityTimeScale(this.world, entity);
        fx.elapsed = freeClockTime(fx.clock.paused, fx.elapsed, step);
        target = fx.elapsed;
      } else {
        const host = this.world.getEntityById(fx.clock.host);
        const playing = host?.tryGetComponent(AnimGraphComponent)?.current;
        // Without its host's play the effect holds where it is
        target = playing ? playing.elapsed - fx.startTime : fx.simulation.time;
      }

      const root =
        entity.tryGetComponent(Transform3DComponent)?.getWorldMatrix(this.root) ?? this.identity;
      fx.simulation.advance(target, root, fx.stopEmittingAt, this.emitterPoses(fx));
      fx.simulation.write(camera, this.unitOf(entity));
      fx.finished = fx.simulation.finished(fx.stopEmittingAt);
      if (fx.finished && fx.removeWhenFinished) done.push(entity);
    }
    for (const entity of done) this.world.removeEntity(entity);
  }

  // World units per unit of the frame the effect is authored in: the scale of the host at the
  // top of its VisibilityParentComponent chain, the frame its placement is measured in
  // (SkillEffectSystem's unit). One drawn on its own is authored in the unit of the stage it plays
  // on (RootFrameComponent), 1 without
  private unitOf(entity: Entity): number {
    let host: Entity | undefined;
    for (let link = entity.tryGetComponent(VisibilityParentComponent); link;) {
      const parent = this.world.getEntityById(link.parent);
      if (!parent) break;
      host = parent;
      link = parent.tryGetComponent(VisibilityParentComponent);
    }
    const world = host?.tryGetComponent(Transform3DComponent)?.getWorldMatrix(this.hostWorld);
    if (world) return Math.hypot(world[0], world[1], world[2]);
    return entity.tryGetComponent(RootFrameComponent)?.home.scale[0] ?? 1;
  }

  // The emitter's past, when the effect rides an animated host that can tell it
  private emitterPoses(fx: ParticleEffectComponent): HostEmitterPoses | undefined {
    const emitter = fx.emitter;
    if (!emitter) return undefined;
    const host = this.world.getEntityById(emitter.host);
    const model = host && resolveGLTFModel(host);
    if (!host || !model) return undefined;
    const world =
      host.tryGetComponent(Transform3DComponent)?.getWorldMatrix(this.emitterHostWorld) ??
      this.identity;
    return this.poses.bind(emitter, model, world) ? this.poses : undefined;
  }

  private cameraPosition(): vec3 | undefined {
    const [camera] = this.world.getEntitiesWithComponents([
      Camera3DComponent,
      ActiveCameraTag,
      Transform3DComponent,
    ]);
    if (!camera) return undefined;
    const position = camera
      .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
      .getPosition();
    return vec3.set(this.camera, position[0], position[1], position[2]);
  }
}
