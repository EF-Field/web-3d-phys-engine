import type { FacialClip } from '../facial/facial';
import type { AdditiveReference } from './additive';
import type { ClipEvent } from './events';
import type { HumanoidClip } from '../humanoid/clip';
import type { ClipMotion } from './motion';
import type { ClipObjects } from './objects';
import type { ClipParameter } from './parameters';

export interface AnimationSampler {
  input: Float32Array; // keyframe times, seconds
  output: Float32Array; // keyframe values (3/4 floats per key, ×3 for CUBICSPLINE)
  interpolation: 'STEP' | 'LINEAR' | 'CUBICSPLINE';
}

export interface AnimationChannel {
  node: number;
  path: 'translation' | 'rotation' | 'scale' | 'weights';
  sampler: number; // index into AnimationClip.samplers
}

export interface ClipFrame {
  translation: AnimationSampler;
  rotation: AnimationSampler;
}

export interface AnimationClip {
  name: string;
  channels: AnimationChannel[];
  // Samplers are shared between channels in real documents, so they stay a separate list
  // instead of being inlined per channel.
  samplers: AnimationSampler[];
  duration: number; // seconds, max sampler input
  // A Unity humanoid clip's body: muscle/root/goal curves as channel-less samplers (from the
  // animation's extras.HGRP_humanoid), solved against the model's Avatar when played.
  humanoid?: HumanoidClip;
  // Where a clip that is not humanoid takes the body that plays it (extras.HGRP_motion)
  motion?: ClipMotion;
  // Where the clip carries the character's own frame, by time: a transform in the model's space
  // (translation 3 floats, rotation 4 per key) of the frame the character stands in. The
  // channels pose the skeleton in that carried frame, so whoever places the entity moves it
  // along (`rootFrameOf`) — a choreography authored on a stage rather than in place.
  frame?: ClipFrame;
  // The face clip that accompanies this body clip (extras.HGRP_facial): ctrl weight curves on
  // their own timeline, layered on the face bones by the facial layer.
  facial?: FacialClip;
  // The Animator float parameters the clip drives (extras.HGRP_parameters: WeaponHide, …)
  parameters: ClipParameter[];
  // Objects switched on and off and blend shape weights (extras.HGRP_activation /
  // HGRP_blendShapes)
  objects: ClipObjects;
  // AnimationEvents by time (extras.HGRP_events): SetWetIntensity, WeaponVisible, …
  events: ClipEvent[];
  // The pose an additive layer plays the clip against (extras.HGRP_additiveReference)
  additiveReference?: AdditiveReference;
  // The families the clip belongs to, in its asset set's vocabulary: what systems switch on
  // (clipTagged), so none of them reads meaning off a clip's name
  tags?: ReadonlySet<string>;
}
