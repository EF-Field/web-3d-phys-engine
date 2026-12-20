import type { FacialEmotion, FacialSampler } from '@animation/facial/facial';
import { createFacialLips } from '@animation/facial/lips';
import { Component } from '@ecs/core/ecs/Component';

/**
 * Per-entity state of the facial layer (FacialSystem): the controller weights of the current
 * frame and the auto-blink clock. The rig itself lives on the model (GLTFModel.facial); the
 * weights buffer is sized from it on the first update, as the asset may still be loading when
 * the entity is created.
 */
export class FacialComponent extends Component {
  static componentName = 'Facial';

  enabled = true;
  // The emotion the face rests in, on the entity's rig; unset: the rig's own (FacialRig.resting)
  emotion: FacialEmotion | undefined = undefined;
  weights?: Float32Array;
  // Seconds into the blink being played; negative while the eyes are open
  blinkTime = -1;
  // Seconds until the next blink starts
  nextBlink = 0;
  // Seconds of the emotion's eye darting played
  speyeTime = 0;
  // What the entity is saying (SpeakerSystem) and the second of it: its mouth follows
  speech: { sampler: FacialSampler; time: number } | undefined = undefined;
  readonly lips = createFacialLips();

  constructor() {
    super(FacialComponent.componentName);
  }

  reset(): void {
    super.reset();
    this.enabled = true;
    this.emotion = undefined;
    this.weights = undefined;
    this.blinkTime = -1;
    this.nextBlink = 0;
    this.speyeTime = 0;
    this.speech = undefined;
  }
}
