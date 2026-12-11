import { Mesh3DComponent } from '../../components/physics/mesh/Mesh3DComponent';
import { AnimCurvesComponent } from '../../components/rendering/AnimCurvesComponent';
import { AnimEventsComponent } from '../../components/rendering/AnimEventsComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { RootFrameComponent } from '../../components/rendering/RootFrameComponent';
import { RootMotionComponent } from '../../components/rendering/RootMotionComponent';
import { SequenceComponent } from '../../components/rendering/SequenceComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { System } from '@ecs/core/ecs/System';
import { PoseAccumulator, type AnimPoseTarget } from '@animation/graph/accumulator';
import { clipEventsPassed } from '@animation/clip/events';
import { clipSourceOf } from '@animation/graph/clipSource';
import { PoseInertializer } from '@animation/graph/inertialization';
import type { AnimPlayback } from '@animation/graph/program';
import type { AnimPoseSource } from '@animation/graph/source';
import { rootFrameOf, rootMotionOf } from '@animation/locomotion/rootMotion';
import type { AnimationClip } from '@animation/clip/types';
import type { AnimatedModel } from '@animation/rig';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { resolveGLTFModel } from './skeletonModel';
import { vec3 } from 'gl-matrix';

/**
 * Plays each skinned entity's animation graph (AnimGraphComponent) into its local pose — or its
 * timeline (SequenceComponent), which takes the graph's place while it holds a run.
 *
 * Runs as a render system so it sits between the logic tick and the extraction in
 * WebGPURenderSystem: the palette SkeletonPoseSystem builds from this pose is read in the same
 * updateRender pass, in priority order, and never lags a frame behind the transforms it
 * accompanies. Layers that edit the local pose (FacialSystem) run between the two.
 *
 * A frame moves the graph's clocks (while it plays), flattens it into weighted clips and
 * blends them from scratch (PoseAccumulator): a node no clip keys holds its bind pose (glTF's
 * rule), and a layer added on top of the pose (the face) is never added to the previous
 * frame's result. A humanoid clip's body is solved against the model's Avatar
 * (GLTFModel.humanoid), once for all the humanoid clips playing. A model posed through
 * another (GLTFModel.proxy) has the graph played on that model and the pose carried over.
 *
 * An inertial transition (AnimTransitionDef.inertial) cuts the graph to its target; the pose
 * the cut left then decays into the graph's over the transition's length (PoseInertializer),
 * before any layer sees it.
 *
 * Beside the pose, the clips' Animator parameter curves go to the entity's AnimCurvesComponent
 * and, on a frame the graph advanced, the motion of the advance to its RootMotionComponent and
 * the AnimationEvents the playing state's clip passed to its AnimEventsComponent; where the
 * clips carry the entity's frame, playing or paused, to its RootFrameComponent.
 */
export class SkeletalAnimationSystem extends System {
  // Models a humanoid clip was asked to play on without an Avatar to solve it against; warned once
  private readonly unboundModels = new WeakSet<AnimatedModel>();
  // Clips an additive layer played without a reference pose; warned once
  private readonly unreferencedClips = new WeakSet<AnimationClip>();
  // The curves of an entity without AnimCurvesComponent: blended like any, read by no one
  private readonly unreadCurves = new Map<number, number>();
  private readonly accumulators = new WeakMap<SkeletonComponent, PoseAccumulator>();
  // The pose a proxied entity's graph plays into, on its proxy's source model
  private readonly sourceTargets = new WeakMap<PoseAccumulator, AnimPoseTarget>();
  private readonly inertializers = new WeakMap<PoseAccumulator, PoseInertializer>();
  // What each event listener's state played as of the previous frame: the start of the window
  // this frame's events are taken from
  private readonly lastPlayed = new WeakMap<AnimEventsComponent, AnimPlayback>();

  constructor() {
    super('SkeletalAnimationSystem', SystemPriorities.ANIMATION, 'render');
  }

  update(deltaTime: number): void {
    const entities = this.world.getEntitiesWithComponents([SkeletonComponent, Mesh3DComponent]);

    for (const entity of entities) {
      const skeleton = entity.getComponent<SkeletonComponent>(SkeletonComponent.componentName);
      const model = resolveGLTFModel(entity);
      if (!skeleton || !model?.nodes || !model.roots) {
        continue;
      }
      if (!skeleton.initialized) {
        this.initializeSkeleton(skeleton, model);
      }

      // The model the graph plays on: the entity's own, or the one it is posed through
      const proxy = model.proxy;
      const posing = proxy?.source ?? model;
      const accumulator = this.accumulatorOf(skeleton, posing);
      accumulator.begin();
      const animation = entity.tryGetComponent(AnimGraphComponent);
      const sequence = entity.tryGetComponent(SequenceComponent);
      // A timeline poses the entity in place of its graph, on its own clock
      const clock = sequence?.run ? sequence : animation;
      const graph: AnimPoseSource | undefined = sequence?.run ?? animation?.graph;
      const motion = entity.tryGetComponent(RootMotionComponent);
      motion?.clear();
      const frame = entity.tryGetComponent(RootFrameComponent);
      if (frame) rootFrameOf([], frame);
      if (clock && graph) {
        const clips = clipSourceOf(posing);
        if (clock.playing) graph.advance(deltaTime * clock.speed, clips);
        const contributions = graph.evaluate(clips);
        for (const { clip, time, weight, overlays } of contributions) {
          this.warnUnbound(accumulator.add(clip, time, weight, overlays), posing, clip);
        }
        for (const layer of graph.layers(clips)) {
          for (const { clip, time, weight } of layer.contributions) {
            this.warnUnreferenced(accumulator.addAdditive(clip, time, layer.weight * weight), clip);
          }
        }
        if (motion && clock.playing) {
          rootMotionOf(posing, contributions, motion);
          if (proxy) vec3.scale(motion.translation, motion.translation, proxy.transfer.scale);
        }
        if (frame) {
          rootFrameOf(contributions, frame);
          if (proxy) vec3.scale(frame.translation, frame.translation, proxy.transfer.scale);
        }
        if (animation) animation.current = graph.current(clips);
      } else if (animation) {
        animation.current = undefined;
      }
      const events = entity.tryGetComponent(AnimEventsComponent);
      if (events) this.collectEvents(events, animation?.current, clock?.playing ?? false);
      const pose = {
        translations: skeleton.translations!,
        rotations: skeleton.rotations!,
        scales: skeleton.scales!,
      };
      const curves = entity.tryGetComponent(AnimCurvesComponent)?.values ?? this.unreadCurves;
      const target = proxy
        ? { ...this.sourceTargetOf(accumulator), curves }
        : { pose, active: skeleton.nodeActive!, weights: skeleton.morphWeights, curves };
      accumulator.finalize(target);
      if (clock && graph) {
        const played = clock.playing ? deltaTime * clock.speed : 0;
        this.inertializerOf(accumulator).apply(target.pose, played, graph.takeInertialization());
      }
      if (proxy) proxy.transfer.apply(target.pose, pose);
    }
  }

  /**
   * The events the playing state's clip passed since the previous frame (Unity fires the
   * events of the clip it plays; pose graph design §3.8). A state that keeps playing the same
   * clip fires what its clock moved over, loops included; a state just entered — or replayed
   * from its start — fires from the clip's start. A paused graph fires nothing, so a scrubbed
   * clip never replays its events.
   */
  private collectEvents(
    events: AnimEventsComponent,
    current: AnimPlayback | undefined,
    playing: boolean,
  ): void {
    events.fired.length = 0;
    const last = this.lastPlayed.get(events);
    if (current) this.lastPlayed.set(events, { ...current });
    else this.lastPlayed.delete(events);
    if (!current || !playing || current.clip.events.length === 0) return;
    const { clip } = current;
    const continued =
      last !== undefined &&
      last.clip === clip &&
      last.state === current.state &&
      current.elapsed >= last.elapsed;
    if (!continued) {
      clipEventsPassed(clip.events, clip.duration, -1, current.time, 0, events.fired);
      return;
    }
    const wraps =
      current.loop && clip.duration > 0
        ? Math.floor((current.elapsed * current.speed) / clip.duration) -
          Math.floor((last.elapsed * last.speed) / clip.duration)
        : 0;
    clipEventsPassed(clip.events, clip.duration, last.time, current.time, wraps, events.fired);
  }

  private inertializerOf(accumulator: PoseAccumulator): PoseInertializer {
    let inertializer = this.inertializers.get(accumulator);
    if (!inertializer) {
      inertializer = new PoseInertializer(accumulator.model.nodes!.length);
      this.inertializers.set(accumulator, inertializer);
    }
    return inertializer;
  }

  // A proxied entity's graph poses its proxy's source model, which has nodes of its own: the
  // accumulator gets pose buffers of that model's shape
  private sourceTargetOf(accumulator: PoseAccumulator): AnimPoseTarget {
    let target = this.sourceTargets.get(accumulator);
    if (!target) {
      const { model } = accumulator;
      const count = model.nodes!.length;
      target = {
        pose: {
          translations: new Float32Array(count * 3),
          rotations: new Float32Array(count * 4),
          scales: new Float32Array(count * 3),
        },
        active: new Uint8Array(count),
        weights: model.instances.map((instance) => {
          const defaults = model.meshes[instance.meshIndex].weights;
          return defaults && new Float32Array(defaults.length);
        }),
        curves: this.unreadCurves,
      };
      this.sourceTargets.set(accumulator, target);
    }
    return target;
  }

  private accumulatorOf(skeleton: SkeletonComponent, model: AnimatedModel): PoseAccumulator {
    let accumulator = this.accumulators.get(skeleton);
    if (accumulator?.model !== model) {
      accumulator = new PoseAccumulator(model);
      this.accumulators.set(skeleton, accumulator);
    }
    return accumulator;
  }

  private warnUnbound(solved: boolean, model: AnimatedModel, clip: AnimationClip): void {
    if (solved || this.unboundModels.has(model)) return;
    this.unboundModels.add(model);
    console.warn(
      `[SkeletalAnimationSystem] humanoid clip ${clip.name} plays on a model without an Avatar binding: only its secondary bones move`,
    );
  }

  private warnUnreferenced(added: boolean, clip: AnimationClip): void {
    if (added || this.unreferencedClips.has(clip)) return;
    this.unreferencedClips.add(clip);
    console.warn(
      `[SkeletalAnimationSystem] ${clip.name} plays in an additive layer but carries no additive reference pose: it adds nothing (reconvert its clips)`,
    );
  }

  /**
   * Allocate the pose buffers. Deferred to the first update because the asset may still be
   * loading when the entity is created; their sizes come from the document's node and joint
   * counts.
   */
  private initializeSkeleton(skeleton: SkeletonComponent, model: GLTFModel): void {
    const count = model.nodes!.length;

    skeleton.translations = new Float32Array(count * 3);
    skeleton.rotations = new Float32Array(count * 4);
    skeleton.scales = new Float32Array(count * 3);
    skeleton.worldMatrices = new Float32Array(count * 16);
    skeleton.nodeActive = new Uint8Array(count).fill(1);

    skeleton.palettes = (model.skins ?? []).map(
      (skin) => new Float32Array(skin.joints.length * 16),
    );
    skeleton.morphWeights = model.instances.map((instance) => {
      const defaults = model.meshes[instance.meshIndex].weights;
      return defaults && new Float32Array(defaults.length);
    });
  }
}
