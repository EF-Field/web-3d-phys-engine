import { quat } from 'gl-matrix';
import { applyClipObjects } from '../clip/objects';
import { sampleClipParameters } from '../clip/parameters';
import { bindPoseOf, type LocalPose } from '../clip/pose';
import type { AnimationClip } from '../clip/types';
import type { AnimatedModel } from '../rig';
import { sampleAnimationSampler } from '../clip/sampler';
import { writeHumanoidPose } from '../humanoid/binding';
import { sampleHumanoidClip, sampleHumanoidRoot } from '../humanoid/clip';
import { MUSCLE_COUNT, solveHumanoidPose, type HumanoidRoot } from '../humanoid/humanoid';
import type { AnimOverlaySample } from './program';
import { copyAt, quatAt } from '../math';

/** Everything a frame of animation writes on a skinned model. */
export interface AnimPoseTarget {
  pose: LocalPose;
  // Per document node, 1 while its object is active
  active: Uint8Array;
  // Morph weights per mesh instance (AnimatedModel.instances order)
  weights: (Float32Array | undefined)[];
  // Animator parameter curves by hash
  curves: Map<number, number>;
}

const TRANSLATION = 0;
const ROTATION = 1;
const SCALE = 2;

// What additive contributions changed on a node
const ADDED_ANY = 1;
const ADDED_TRANSLATION = 2;
const ADDED_ROTATION = 4;
const ADDED_SCALE = 8;
const IDENTITY = quat.create();

const accumulated = quat.create();
const incoming = quat.create();
const delta = quat.create();
const scratchValue = new Float32Array(4);
const scratchBody: HumanoidRoot = { translation: [0, 0, 0], rotation: quat.create() };

/**
 * Blends any number of weighted clip samples into one pose, in two domains:
 *
 * - **humanoid**: a humanoid clip's body is muscles plus the body transform; every humanoid
 *   contribution is averaged there (muscles and position linearly, the body rotation by
 *   slerp) and solved once, the way Mecanim blends humanoid motions. Blending solved bones
 *   instead would bend a limb through poses no clip holds.
 * - **TRS**: per node and per channel (translation, rotation, scale). A generic clip covers
 *   every node — what it does not key holds the bind pose, glTF's rule. A humanoid clip covers
 *   only what its channels key; the rest of its share goes to the node's default, the solved
 *   body (the Avatar's nodes) or the bind pose.
 *
 * So a node ends as `(Σ covered wᵢ·vᵢ + (W − covered)·default) / W`. Rotations fold in by
 * progressive slerp (each sample slerped in by its share of the weight so far), which is
 * exactly a slerp for two samples — a crossfade — and a normalized weighted mean for more.
 *
 * A contribution's overlays (props' clips on the state's clock) override what they key within
 * that contribution.
 *
 * An additive contribution (`addAdditive`) adds its clip's difference from the clip's
 * additive reference pose onto the blend, scaled by its weight: muscles and translations add
 * `w·(v − ref)`, rotations turn by `slerp(I, ref⁻¹·v, w)` after the blend's own, scales
 * multiply by `lerp(1, v / ref, w)`. The muscles and the body transform add before the
 * humanoid solve, so a layer adds to the body as Mecanim's additive layers do; node channels
 * add after the blend is resolved. Objects are active where their weighted activity is above 0.5, morph
 * weights and Animator curves are weighted means (a curve a clip lacks counts as 0, the
 * controller's default); an overlay's own Animator curves are its prop's, not the body's.
 * An additive contribution adds no morph weights: a layer authored over a body clip may carry a
 * copy of that clip's face curves (UE ribbon sequences do), which would count them twice.
 */
export class PoseAccumulator {
  private readonly bind: LocalPose;
  private readonly nodeCount: number;

  private total = 0;
  private readonly sumT: Float64Array;
  private readonly sumS: Float64Array;
  private readonly accR: Float32Array;
  // Weight covered per node and channel (TRANSLATION, ROTATION, SCALE)
  private readonly covered: Float64Array;

  // One clip's channels, sampled
  private readonly sample: LocalPose;
  // Node-channels a humanoid contribution keys, deduplicated by stamp
  private readonly stamps: Uint32Array;
  private stamp = 0;
  private readonly touched: number[] = [];

  private humanoidWeight = 0;
  private readonly muscles = new Float64Array(MUSCLE_COUNT);
  private readonly rootT = new Float64Array(3);
  private readonly rootQ = quat.create();
  private readonly sampleMuscles = new Float64Array(MUSCLE_COUNT);
  private readonly sampleRoot: HumanoidRoot = { translation: [0, 0, 0], rotation: quat.create() };
  private readonly solved: { translations: Float32Array; rotations: Float32Array };

  // Weight of the contributions that switch no object and set no morph weight
  private defaultObjects = 0;
  private readonly activeSum: Float64Array;
  private readonly activeSample: Uint8Array;
  private readonly morphDefaults: (Float32Array | undefined)[];
  private readonly morphSum: (Float64Array | undefined)[];
  private readonly morphSample: (Float32Array | undefined)[];
  private readonly morphsOfNode: Map<number, (Float32Array | undefined)[]>;
  // Whether a channel of the contribution being sampled wrote morphSample
  private morphsKeyed = false;

  private readonly curveSum = new Map<number, number>();
  private readonly curveSample = new Map<number, number>();

  // What additive contributions add, per node-channel (ADDED_* flags) and to the body
  private readonly added: Uint8Array;
  private readonly addT: Float64Array;
  private readonly addR: Float32Array;
  private readonly addS: Float64Array;
  private humanoidAdded = false;
  private readonly addMuscles = new Float64Array(MUSCLE_COUNT);
  private readonly addRootT = new Float64Array(3);
  private readonly addRootQ = new Float32Array([0, 0, 0, 1]);

  constructor(readonly model: AnimatedModel) {
    this.bind = bindPoseOf(model);
    const n = (this.nodeCount = (model.nodes ?? []).length);
    this.sumT = new Float64Array(n * 3);
    this.sumS = new Float64Array(n * 3);
    this.accR = new Float32Array(n * 4);
    this.covered = new Float64Array(n * 3);
    this.sample = {
      translations: new Float32Array(n * 3),
      rotations: new Float32Array(n * 4),
      scales: new Float32Array(n * 3),
    };
    this.stamps = new Uint32Array(n * 3);
    this.solved = { translations: new Float32Array(n * 3), rotations: new Float32Array(n * 4) };
    this.activeSum = new Float64Array(n);
    this.activeSample = new Uint8Array(n);
    this.morphDefaults = model.instances.map(
      (instance) => model.meshes[instance.meshIndex].weights,
    );
    this.morphSum = this.morphDefaults.map((d) => d && new Float64Array(d.length));
    this.added = new Uint8Array(n);
    this.addT = new Float64Array(n * 3);
    this.addR = new Float32Array(n * 4);
    this.addS = new Float64Array(n * 3);
    this.morphSample = this.morphDefaults.map((d) => d && new Float32Array(d.length));
    this.morphsOfNode = new Map();
    model.instances.forEach((instance, i) => {
      const list = this.morphsOfNode.get(instance.node) ?? [];
      list.push(this.morphSample[i]);
      this.morphsOfNode.set(instance.node, list);
    });
  }

  /** Starts a frame: nothing accumulated. */
  begin(): void {
    this.total = 0;
    this.sumT.fill(0);
    this.sumS.fill(0);
    this.covered.fill(0);
    this.humanoidWeight = 0;
    this.muscles.fill(0);
    this.rootT.fill(0);
    this.defaultObjects = 0;
    this.activeSum.fill(0);
    for (const sum of this.morphSum) sum?.fill(0);
    this.curveSum.clear();
    this.added.fill(0);
    this.humanoidAdded = false;
  }

  /**
   * Adds `clip` at `time` with `weight`. Returns false when the clip is humanoid and the model
   * has no Avatar to solve it against: only its channels count then.
   */
  add(
    clip: AnimationClip,
    time: number,
    weight: number,
    overlays: readonly AnimOverlaySample[] = [],
  ): boolean {
    if (!(weight > 0)) return true;
    this.total += weight;
    this.morphsKeyed = false;
    let solvable = true;
    if (clip.humanoid) {
      const binding = this.model.humanoid;
      if (binding) this.addHumanoid(clip, time, weight);
      else solvable = false;
      this.stamp++;
      this.touched.length = 0;
      this.sampleChannels(clip, time, true);
      for (const overlay of overlays) this.sampleChannels(overlay.clip, overlay.time, true);
      for (const key of this.touched) this.fold(key, weight);
    } else {
      this.sample.translations.set(this.bind.translations);
      this.sample.rotations.set(this.bind.rotations);
      this.sample.scales.set(this.bind.scales);
      this.sampleChannels(clip, time, false);
      for (const overlay of overlays) this.sampleChannels(overlay.clip, overlay.time, false);
      for (let key = 0; key < this.nodeCount * 3; key++) this.fold(key, weight);
    }
    this.addObjects(clip, time, weight, overlays);
    sampleClipParameters(clip.parameters, time, this.curveSample);
    for (const [hash, value] of this.curveSample) {
      this.curveSum.set(hash, (this.curveSum.get(hash) ?? 0) + weight * value);
    }
    return solvable;
  }

  /**
   * Adds `clip` at `time` additively with `weight`: its difference from its additive reference
   * pose. Returns false when the clip has no reference pose, which leaves the pose as it is.
   * The order of additive contributions only matters to rotations, and only to second order.
   */
  addAdditive(clip: AnimationClip, time: number, weight: number): boolean {
    const reference = clip.additiveReference;
    if (!reference) return false;
    if (!(weight > 0)) return true;
    const binding = this.model.humanoid;
    if (clip.humanoid && binding) {
      const humanoid = clip.humanoid;
      if (!this.humanoidAdded) {
        this.addMuscles.fill(0);
        this.addRootT.fill(0);
        quat.identity(this.addRootQ);
        this.humanoidAdded = true;
      }
      if (reference.muscles) {
        for (let m = 0; m < MUSCLE_COUNT; m++) {
          const sampler = humanoid.muscles[m];
          const ref = reference.muscles[m];
          if (!sampler || Number.isNaN(ref)) continue;
          sampleAnimationSampler(sampler, time, 1, false, scratchValue, 0);
          this.addMuscles[m] += weight * (scratchValue[0] - ref);
        }
      }
      if (reference.body && humanoid.root) {
        sampleHumanoidRoot(humanoid, time, binding.defaults.root, scratchBody);
        for (let k = 0; k < 3; k++) {
          this.addRootT[k] += weight * (scratchBody.translation[k] - reference.body.translation[k]);
        }
        quat.invert(delta, reference.body.rotation);
        quat.multiply(delta, delta, scratchBody.rotation);
        this.turnBy(this.addRootQ, 0, delta, weight);
      }
    }
    for (const channel of clip.channels) {
      const ref = reference.nodes.get(channel.node);
      const sampler = clip.samplers[channel.sampler];
      if (!ref || !sampler || channel.path === 'weights') continue;
      const node = channel.node;
      if (!(this.added[node] & ADDED_ANY)) {
        this.addT.fill(0, node * 3, node * 3 + 3);
        this.addS.fill(1, node * 3, node * 3 + 3);
        this.addR.set(IDENTITY, node * 4);
        this.added[node] |= ADDED_ANY;
      }
      if (channel.path === 'rotation') {
        sampleAnimationSampler(sampler, time, 4, true, scratchValue, 0);
        quat.invert(delta, ref.rotation);
        quat.multiply(delta, delta, scratchValue);
        this.turnBy(this.addR, node * 4, delta, weight);
        this.added[node] |= ADDED_ROTATION;
        continue;
      }
      sampleAnimationSampler(sampler, time, 3, false, scratchValue, 0);
      if (channel.path === 'translation') {
        for (let k = 0; k < 3; k++) {
          this.addT[node * 3 + k] += weight * (scratchValue[k] - ref.translation[k]);
        }
        this.added[node] |= ADDED_TRANSLATION;
      } else {
        for (let k = 0; k < 3; k++) {
          const ratio = ref.scale[k] !== 0 ? scratchValue[k] / ref.scale[k] : 1;
          this.addS[node * 3 + k] *= 1 + weight * (ratio - 1);
        }
        this.added[node] |= ADDED_SCALE;
      }
    }
    return true;
  }

  // values[offset..offset+4] ← values · slerp(I, turn, weight)
  private turnBy(values: Float32Array, offset: number, turn: quat, weight: number): void {
    quat.slerp(incoming, IDENTITY, turn, weight);
    quatAt(accumulated, values, offset);
    quat.multiply(accumulated, accumulated, incoming);
    quat.normalize(accumulated, accumulated);
    values.set(accumulated, offset);
  }

  /** Writes the blend into `target`; with nothing added, the bind pose and the defaults. */
  finalize(target: AnimPoseTarget): void {
    const W = this.total;
    const defaults = this.defaultsPose();
    const { translations, rotations, scales } = target.pose;
    target.curves.clear();
    if (!(W > 0)) {
      translations.set(this.bind.translations);
      rotations.set(this.bind.rotations);
      scales.set(this.bind.scales);
      target.active.fill(1);
      target.weights.forEach((weights, i) => {
        const d = this.morphDefaults[i];
        if (weights && d) weights.set(d);
      });
      return;
    }
    for (let node = 0; node < this.nodeCount; node++) {
      const coveredT = this.covered[node * 3 + TRANSLATION];
      const coveredS = this.covered[node * 3 + SCALE];
      for (let k = node * 3; k < node * 3 + 3; k++) {
        translations[k] = (this.sumT[k] + (W - coveredT) * defaults.translations[k]) / W;
        scales[k] = (this.sumS[k] + (W - coveredS) * this.bind.scales[k]) / W;
      }
      const coveredR = this.covered[node * 3 + ROTATION];
      const r = node * 4;
      if (coveredR > 0) {
        quatAt(accumulated, this.accR, r);
        if (W > coveredR) {
          quatAt(incoming, defaults.rotations, r);
          quat.slerp(accumulated, accumulated, incoming, (W - coveredR) / W);
        }
        quat.normalize(accumulated, accumulated);
        rotations.set(accumulated, r);
      } else {
        copyAt(rotations, r, defaults.rotations, r, 4);
      }
      if (this.added[node]) this.applyAdded(node, translations, rotations, scales);
    }
    for (let node = 0; node < this.nodeCount; node++) {
      target.active[node] = (this.activeSum[node] + this.defaultObjects) / W > 0.5 ? 1 : 0;
    }
    target.weights.forEach((weights, i) => {
      const sum = this.morphSum[i];
      const d = this.morphDefaults[i];
      if (!weights || !sum || !d) return;
      for (let k = 0; k < weights.length; k++) {
        weights[k] = (sum[k] + this.defaultObjects * d[k]) / W;
      }
    });
    for (const [hash, sum] of this.curveSum) target.curves.set(hash, sum / W);
  }

  private applyAdded(
    node: number,
    translations: Float32Array,
    rotations: Float32Array,
    scales: Float32Array,
  ): void {
    const flags = this.added[node];
    if (flags & ADDED_TRANSLATION) {
      for (let k = node * 3; k < node * 3 + 3; k++) translations[k] += this.addT[k];
    }
    if (flags & ADDED_SCALE) {
      for (let k = node * 3; k < node * 3 + 3; k++) scales[k] *= this.addS[k];
    }
    if (flags & ADDED_ROTATION) {
      quatAt(accumulated, rotations, node * 4);
      quatAt(incoming, this.addR, node * 4);
      quat.multiply(accumulated, accumulated, incoming);
      quat.normalize(accumulated, accumulated);
      rotations.set(accumulated, node * 4);
    }
  }

  private addHumanoid(clip: AnimationClip, time: number, weight: number): void {
    const binding = this.model.humanoid!;
    sampleHumanoidClip(clip.humanoid!, time, binding.defaults, this.sampleMuscles, this.sampleRoot);
    for (let m = 0; m < MUSCLE_COUNT; m++) this.muscles[m] += weight * this.sampleMuscles[m];
    for (let k = 0; k < 3; k++) this.rootT[k] += weight * this.sampleRoot.translation[k];
    this.humanoidWeight += weight;
    quat.slerp(this.rootQ, this.rootQ, this.sampleRoot.rotation, weight / this.humanoidWeight);
  }

  // What a node's uncovered share holds: the solved body on the Avatar's nodes, else the bind pose
  private defaultsPose(): { translations: Float32Array; rotations: Float32Array } {
    const binding = this.model.humanoid;
    if (!(this.humanoidWeight > 0) || !binding) return this.bind;
    const h = this.humanoidWeight;
    for (let m = 0; m < MUSCLE_COUNT; m++) this.muscles[m] /= h;
    const root = binding.scratch.root;
    root.translation[0] = this.rootT[0] / h;
    root.translation[1] = this.rootT[1] / h;
    root.translation[2] = this.rootT[2] / h;
    quat.normalize(root.rotation, this.rootQ);
    if (this.humanoidAdded) {
      for (let m = 0; m < MUSCLE_COUNT; m++) this.muscles[m] += this.addMuscles[m];
      for (let k = 0; k < 3; k++) root.translation[k] += this.addRootT[k];
      quat.multiply(root.rotation, root.rotation, this.addRootQ);
      quat.normalize(root.rotation, root.rotation);
    }
    solveHumanoidPose(
      binding.rig,
      this.muscles,
      0,
      root,
      binding.scratch.pose,
      binding.scratch.worlds,
    );
    this.solved.translations.set(this.bind.translations);
    this.solved.rotations.set(this.bind.rotations);
    writeHumanoidPose(binding, this.solved.translations, this.solved.rotations);
    return this.solved;
  }

  // A clip's channels into the samples; `track` records each TRS node-channel they key
  private sampleChannels(clip: AnimationClip, time: number, track: boolean): void {
    for (const channel of clip.channels) {
      const sampler = clip.samplers[channel.sampler];
      if (!sampler) continue;
      if (channel.path === 'weights') {
        if (!this.morphsKeyed) this.resetMorphSample();
        this.morphsKeyed = true;
        // One key holds a value per morph target of the node's mesh (glTF 2.0 §3.11)
        for (const weights of this.morphsOfNode.get(channel.node) ?? []) {
          if (weights) sampleAnimationSampler(sampler, time, weights.length, false, weights, 0);
        }
        continue;
      }
      const rotation = channel.path === 'rotation';
      const stride = rotation ? 4 : 3;
      const target = rotation
        ? this.sample.rotations
        : channel.path === 'translation'
          ? this.sample.translations
          : this.sample.scales;
      sampleAnimationSampler(sampler, time, stride, rotation, target, channel.node * stride);
      if (!track) continue;
      const key =
        channel.node * 3 +
        (rotation ? ROTATION : channel.path === 'translation' ? TRANSLATION : SCALE);
      if (this.stamps[key] !== this.stamp) {
        this.stamps[key] = this.stamp;
        this.touched.push(key);
      }
    }
  }

  // Folds the sample's value of one node-channel in with `weight`
  private fold(key: number, weight: number): void {
    const node = (key / 3) | 0;
    const channel = key - node * 3;
    const covered = this.covered[key];
    this.covered[key] = covered + weight;
    if (channel === ROTATION) {
      const r = node * 4;
      if (covered > 0) {
        quatAt(accumulated, this.accR, r);
        quatAt(incoming, this.sample.rotations, r);
        quat.slerp(accumulated, accumulated, incoming, weight / (covered + weight));
        this.accR.set(accumulated, r);
      } else {
        copyAt(this.accR, r, this.sample.rotations, r, 4);
      }
      return;
    }
    const sum = channel === TRANSLATION ? this.sumT : this.sumS;
    const values = channel === TRANSLATION ? this.sample.translations : this.sample.scales;
    for (let k = node * 3; k < node * 3 + 3; k++) sum[k] += weight * values[k];
  }

  private resetMorphSample(): void {
    this.morphSample.forEach((sample, i) => sample?.set(this.morphDefaults[i]!));
  }

  private addObjects(
    clip: AnimationClip,
    time: number,
    weight: number,
    overlays: readonly AnimOverlaySample[],
  ): void {
    const sources = [{ clip, time }, ...overlays].filter(
      (s) => s.clip.objects.activation.length > 0 || s.clip.objects.blendShapes.length > 0,
    );
    if (sources.length === 0 && !this.morphsKeyed) {
      this.defaultObjects += weight;
      return;
    }
    this.activeSample.fill(1);
    if (!this.morphsKeyed) this.resetMorphSample();
    for (const source of sources) {
      applyClipObjects(
        source.clip.objects,
        source.time,
        this.activeSample,
        (node) => this.morphsOfNode.get(node) ?? [],
      );
    }
    for (let node = 0; node < this.nodeCount; node++) {
      this.activeSum[node] += weight * this.activeSample[node];
    }
    this.morphSum.forEach((sum, i) => {
      const sample = this.morphSample[i];
      if (!sum || !sample) return;
      for (let k = 0; k < sum.length; k++) sum[k] += weight * sample[k];
    });
  }
}
