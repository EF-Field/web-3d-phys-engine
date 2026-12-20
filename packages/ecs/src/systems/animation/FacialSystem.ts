import { Mesh3DComponent } from '../../components/physics/mesh/Mesh3DComponent';
import { AnimCurvesComponent } from '../../components/rendering/AnimCurvesComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { AnimatorStateComponent } from '../../components/rendering/AnimatorStateComponent';
import { FacialComponent } from '../../components/rendering/FacialComponent';
import { SequenceComponent } from '../../components/rendering/SequenceComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { System } from '@ecs/core/ecs/System';
import {
  ANIM_EMOTION_WEIGHT_HASH,
  applyBlinkWeights,
  applySpeyeWeights,
  applyFacialBlendShapes,
  applyFacialMouth,
  applyFacialPose,
  clampFacialWeights,
  facialApplyWeight,
  facialClipWeights,
  type FacialBlink,
  type FacialRig,
} from '@animation/facial/facial';
import { layFacialLips } from '@animation/facial/lips';
import type { SequenceFace } from '@animation/sequence/evaluate';
import { resolveGLTFModel } from './skeletonModel';

/**
 * The facial layer: between the clip sampling (SkeletalAnimationSystem) and the pose
 * composition (SkeletonPoseSystem), sets the face bones of every entity whose model has a face
 * rig (GLTFModel.facial). The weights are the resting emotion, overridden per region by the face
 * clip that accompanies the body clip the playing state plays (AnimGraphComponent.current), with the auto-blink laid
 * over it unless the face clip pauses it. The same weights drive the rig's blendshapes (the brow morph targets).
 * How far the rig's pose replaces the body clip's own face channels is the clip's
 * `AnimEmotionWeight` curve (facialApplyWeight): a clip that animates the face itself switches
 * the rig off. A timeline (SequenceComponent) playing a face track stands in for the face clip and
 * takes the face over any clip; one playing lips alone takes the mouth and leaves the rest of the
 * face as the clip has it, on the rig or on the bones; so does what the entity says
 * (FacialComponent.speech) where no timeline plays. A clip a rigless host's state plays (Character Info's display model,
 * AnimatorStateComponent.faceRig) leaves the face to the clip entirely, unless an emotion was
 * chosen for the entity (FacialComponent.emotion), which takes the face over any clip, or a
 * timeline drives the face.
 */
export class FacialSystem extends System {
  constructor() {
    super('FacialSystem', SystemPriorities.FACIAL, 'render');
  }

  update(deltaTime: number): void {
    const entities = this.world.getEntitiesWithComponents([
      SkeletonComponent,
      FacialComponent,
      Mesh3DComponent,
    ]);
    for (const entity of entities) {
      const skeleton = entity.getComponent<SkeletonComponent>(SkeletonComponent.componentName);
      const face = entity.getComponent<FacialComponent>(FacialComponent.componentName);
      const model = resolveGLTFModel(entity);
      const rig = model?.facial;
      if (!skeleton?.initialized || !face?.enabled || !rig) {
        continue;
      }
      if (!face.weights || face.weights.length !== rig.ctrlNames.length) {
        face.weights = new Float32Array(rig.ctrlNames.length);
        face.blinkTime = -1;
        face.nextBlink = rig.resting.blink ? this.blinkInterval(rig.resting.blink) : 0;
      }

      const playing = entity.tryGetComponent(AnimGraphComponent)?.current;
      const animator = entity.tryGetComponent(AnimatorStateComponent);
      const { pose, blink, speye } = face.emotion ?? rig.resting;
      const clip = playing?.clip.facial;
      facialClipWeights(rig, pose, clip, playing?.time ?? 0, face.weights);
      const run = entity.tryGetComponent(SequenceComponent)?.run;
      const timeline = run ? run.facial(rig, pose, face.weights) : this.speak(rig, face);
      const lips = timeline?.lips;
      if (
        face.emotion === undefined &&
        !timeline &&
        animator &&
        !animator.faceRig &&
        playing?.state &&
        animator.stateAt(playing.state)
      ) {
        face.blinkTime = -1;
        continue;
      }
      // The eyes are the clip's still where only lips play
      const pausesBlink =
        timeline?.pausesBlink || ((!timeline || lips !== undefined) && clip?.pauseAutoBlink);

      // The eye darting plays under the blink, unless the face's motion moves the eyes itself
      if (speye && !pausesBlink) {
        face.speyeTime += deltaTime * speye.speed;
        applySpeyeWeights(speye, face.speyeTime, face.weights);
      }
      if (blink && !rig.disableBlink && !pausesBlink) {
        this.advanceBlink(face, blink, deltaTime);
        if (face.blinkTime >= 0) applyBlinkWeights(blink, face.blinkTime, face.weights);
      } else {
        face.blinkTime = -1;
      }
      clampFacialWeights(rig, face.weights);

      // An emotion chosen for the entity, or a timeline's face track, takes the face whatever the
      // clip does with it
      const chosen = face.emotion !== undefined || (timeline !== undefined && !lips);
      const applyWeight = chosen
        ? 1
        : facialApplyWeight(
            entity.tryGetComponent(AnimCurvesComponent)?.values.get(ANIM_EMOTION_WEIGHT_HASH) ?? 0,
          );
      applyFacialPose(
        rig,
        face.weights,
        applyWeight,
        skeleton.translations!,
        skeleton.rotations!,
        skeleton.scales!,
      );
      if (lips) {
        // The rig's pose already carries the lips as far as it applies
        clampFacialWeights(rig, lips.weights);
        applyFacialMouth(
          rig,
          lips.weights,
          lips.share * (1 - applyWeight),
          skeleton.translations!,
          skeleton.rotations!,
          skeleton.scales!,
        );
      }
      applyFacialBlendShapes(rig, face.weights, applyWeight, skeleton.morphWeights);
    }
  }

  // What the entity says, as a timeline playing lips alone has it
  private speak(rig: FacialRig, face: FacialComponent): SequenceFace | undefined {
    if (!face.speech) return undefined;
    const { sampler, time } = face.speech;
    const lips = layFacialLips(rig, sampler, time, face.lips);
    sampler.add(time, face.weights!);
    return { pausesBlink: false, lips };
  }

  private advanceBlink(face: FacialComponent, blink: FacialBlink, deltaTime: number): void {
    if (face.blinkTime >= 0) {
      face.blinkTime += deltaTime * blink.speed;
      if (face.blinkTime > blink.duration) {
        face.blinkTime = -1;
        face.nextBlink = this.blinkInterval(blink);
      }
      return;
    }
    face.nextBlink -= deltaTime;
    if (face.nextBlink <= 0) face.blinkTime = 0;
  }

  // Uniform in [interval, interval + range] (SkeletalMorphCore._GenerateNextRandomInterval)
  private blinkInterval(blink: FacialBlink): number {
    return blink.interval + this.world.replay.random() * blink.intervalRandomRange;
  }
}
