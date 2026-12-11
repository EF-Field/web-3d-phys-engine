import { mat4, quat, vec3 } from 'gl-matrix';
import type { LocalPose } from '../clip/pose';
import { mat4At, quatAt, vec3At } from '../math';
import type { AnimatedModel } from '../rig';
import { restWorldMatrices } from '../rig';

/** A target node that takes a source node's motion. */
export interface PoseTransferBone {
  source: number;
  target: number;
  // The bone the node points at in both skeletons, which lines their rest directions up before
  // the motion is carried over ('parent': the alignment of the nearest driven ancestor; none:
  // the rest orientations are taken as they are)
  aim?: { source: number; target: number } | 'parent';
}

/**
 * A target node that carries the roll of its parent `from` about the direction to `to` (a twist
 * bone between two driven joints): the parent keeps the swing, so the skin along the segment
 * turns with the twist bone instead of wringing at the joint.
 */
export interface PoseTransferRoll {
  node: number;
  from: number;
  to: number;
}

/**
 * A target node that turns by `ratio` of another's turn from its rest (a negative ratio: the
 * other way), the turn taken about axes fixed to the model at rest (an MMD rotation append:
 * PMX bones carry no orientation of their own).
 */
export interface PoseTransferAppend {
  node: number;
  source: number;
  ratio: number;
}

export interface PoseTransferSpec {
  bones: readonly PoseTransferBone[];
  // The body root: it also takes the source root's translation, scaled by `legs`
  root: { source: number; target: number };
  // A hip joint and the end of its leg in each skeleton: their heights scale the translation
  legs: { source: [hip: number, end: number]; target: [hip: number, end: number] };
  rolls?: readonly PoseTransferRoll[];
  appends?: readonly PoseTransferAppend[];
}

/**
 * Carries a pose of one skeleton (the source) onto another of a different build (the target):
 * a driven target node turns, in model space, as its source node turned from its rest, on top of
 * its own rest orientation lined up with the source's (both models stand in the same space:
 * +y up, facing the same way). The body root also moves as the source root moved, scaled by
 * the ratio of their leg heights. Every other node keeps its rest local transform, but for the
 * target's own constraints: roll carriers and rotation appends, evaluated after the nodes they
 * read.
 */
export class PoseTransfer {
  // Target leg height over the source's: what a source translation is scaled by
  readonly scale: number;
  private readonly targetCount: number;
  private readonly sourceOrder: number[];
  private readonly sourceParents: Int32Array;
  private readonly sourceRestInverse: Float32Array; // quat per source node
  private readonly sourceRestRoot = vec3.create();
  // Target nodes in evaluation order: parents and append sources first
  private readonly order: number[];
  private readonly parents: Int32Array;
  private readonly restLocal: Float32Array; // quat per target node
  // Per driven target node: its source node and its aligned rest world rotation
  private readonly driver: Int32Array;
  private readonly alignedRest: Float32Array;
  private readonly rolls = new Map<number, { carrier: number; axis: vec3 }>();
  private readonly carriers = new Map<number, number>(); // carrier -> its `from`
  // Per append: its source, its share, and the rotation from the frame of the source's parent
  // at rest into that of the node's parent
  private readonly appends = new Map<number, { source: number; ratio: number; frame: quat }>();
  // Working set
  private readonly sourceWorld: Float32Array;
  private readonly sourcePosition: Float32Array;
  private readonly world: Float32Array;
  private readonly local: Float32Array;
  private readonly carried: Float32Array; // the roll each carrier takes, in its parent's frame
  private readonly scratch = {
    q0: quat.create(),
    q1: quat.create(),
    q2: quat.create(),
    q3: quat.create(),
    q4: quat.create(),
    q5: quat.create(),
    v0: vec3.create(),
    v1: vec3.create(),
  };

  constructor(
    readonly source: AnimatedModel,
    readonly target: AnimatedModel,
    readonly spec: PoseTransferSpec,
  ) {
    const { q0, q1, v0, v1 } = this.scratch;
    const sourceNodes = source.nodes ?? [];
    const targetNodes = target.nodes ?? [];
    const sourceRest = restWorldMatrices(source);
    const targetRest = restWorldMatrices(target);
    const n = (this.targetCount = targetNodes.length);

    this.sourceParents = parentsOf(source);
    this.sourceOrder = orderOf(source);
    this.sourceRestInverse = new Float32Array(sourceNodes.length * 4);
    for (let i = 0; i < sourceNodes.length; i++) {
      this.sourceRestInverse.set(quat.invert(q0, restRotation(q0, sourceRest, i)), i * 4);
    }
    vec3At(this.sourceRestRoot, sourceRest, spec.root.source * 16 + 12);

    const height = (rest: Float32Array, [hip, end]: [number, number]) =>
      rest[hip * 16 + 13] - rest[end * 16 + 13];
    const srcHeight = height(sourceRest, spec.legs.source);
    const tgtHeight = height(targetRest, spec.legs.target);
    this.scale =
      Math.abs(srcHeight) > 1e-6 && tgtHeight * srcHeight > 0 ? tgtHeight / srcHeight : 1;

    this.parents = parentsOf(target);
    this.restLocal = new Float32Array(n * 4);
    targetNodes.forEach((node, i) => this.restLocal.set(node.rotation, i * 4));

    // Alignments, parents before children so 'parent' finds its ancestor's
    this.driver = new Int32Array(n).fill(-1);
    this.alignedRest = new Float32Array(n * 4);
    const alignment = new Map<number, quat>();
    const bones = [...spec.bones].sort(
      (a, b) => depthOf(this.parents, a.target) - depthOf(this.parents, b.target),
    );
    for (const bone of bones) {
      this.driver[bone.target] = bone.source;
      let align = quat.create();
      if (bone.aim === 'parent') {
        for (let p = this.parents[bone.target]; p >= 0; p = this.parents[p]) {
          const found = alignment.get(p);
          if (found) {
            align = quat.clone(found);
            break;
          }
        }
      } else if (bone.aim) {
        const direction = (rest: Float32Array, from: number, to: number) =>
          vec3.normalize(
            vec3.create(),
            vec3.subtract(
              v0,
              vec3At(vec3.create(), rest, to * 16 + 12),
              vec3At(v1, rest, from * 16 + 12),
            ),
          );
        quat.rotationTo(
          align,
          direction(targetRest, bone.target, bone.aim.target),
          direction(sourceRest, bone.source, bone.aim.source),
        );
      }
      alignment.set(bone.target, align);
      quat.multiply(q0, align, restRotation(q1, targetRest, bone.target));
      this.alignedRest.set(quat.normalize(q0, q0), bone.target * 4);
    }

    for (const { node, from, to } of spec.rolls ?? []) {
      if (this.parents[node] !== from || this.driver[from] < 0) {
        throw new Error(`PoseTransfer: roll carrier ${node} does not hang on driven node ${from}`);
      }
      // The segment's direction in `from`'s frame
      const axis = vec3.subtract(
        vec3.create(),
        vec3At(v0, targetRest, to * 16 + 12),
        vec3At(v1, targetRest, from * 16 + 12),
      );
      vec3.transformQuat(axis, axis, quat.invert(q0, restRotation(q0, targetRest, from)));
      this.rolls.set(from, { carrier: node, axis: vec3.normalize(axis, axis) });
      this.carriers.set(node, from);
    }
    const parentRest = (node: number) => {
      const parent = this.parents[node];
      return parent >= 0 ? restRotation(quat.create(), targetRest, parent) : quat.create();
    };
    for (const { node, source: from, ratio } of spec.appends ?? []) {
      if (this.driver[node] >= 0) continue;
      const frame = quat.invert(quat.create(), parentRest(node));
      quat.multiply(frame, frame, parentRest(from));
      this.appends.set(node, { source: from, ratio, frame });
    }

    this.order = [];
    const placed = new Uint8Array(n);
    const visiting = new Uint8Array(n);
    const place = (i: number) => {
      if (placed[i]) return;
      if (visiting[i]) {
        throw new Error(`PoseTransfer: cycle detected in hierarchy/appends at node ${i}`);
      }
      visiting[i] = 1;
      if (this.parents[i] >= 0) place(this.parents[i]);
      const append = this.appends.get(i);
      if (append) place(append.source);
      visiting[i] = 0;
      placed[i] = 1;
      this.order.push(i);
    };
    for (let i = 0; i < n; i++) place(i);

    this.sourceWorld = new Float32Array(sourceNodes.length * 4);
    this.sourcePosition = new Float32Array(sourceNodes.length * 3);
    this.world = new Float32Array(n * 4);
    this.local = new Float32Array(n * 4);
    this.carried = new Float32Array(n * 4);
  }

  /** Poses the target from `pose`, a local pose of the source: every node of `out` is written. */
  apply(pose: LocalPose, out: LocalPose): void {
    const { q0, q1, q2, q3, q4, v0 } = this.scratch;
    this.composeSource(pose);
    const bind = this.target.nodes ?? [];
    for (let i = 0; i < this.targetCount; i++) {
      out.translations.set(bind[i].translation, i * 3);
      out.scales.set(bind[i].scale, i * 3);
    }
    for (const node of this.order) {
      const parent = this.parents[node];
      const parentWorld = parent >= 0 ? quatAt(q2, this.world, parent * 4) : quat.identity(q2);
      const local = q3;
      const restLocal = quatAt(q4, this.restLocal, node * 4);
      const source = this.driver[node];
      if (source >= 0) {
        // World: the source's turn since its rest, on the aligned rest
        quatAt(q0, this.sourceWorld, source * 4);
        quat.multiply(q0, q0, quatAt(q1, this.sourceRestInverse, source * 4));
        quat.multiply(q0, q0, quatAt(q1, this.alignedRest, node * 4));
        quat.multiply(local, quat.invert(q1, parentWorld), q0);
        const roll = this.rolls.get(node);
        if (roll) this.splitRoll(local, restLocal, roll);
      } else if (this.carriers.has(node)) {
        // The roll is in its parent's frame: the carrier turns by it from its rest
        quat.multiply(local, quatAt(q0, this.carried, this.carriers.get(node)! * 4), restLocal);
      } else {
        const append = this.appends.get(node);
        if (append) {
          // The source's turn in its parent's frame, shared, carried into this node's parent's
          const { source: from, ratio, frame } = append;
          quat.invert(q1, quatAt(q1, this.restLocal, from * 4));
          quat.multiply(q0, quatAt(q0, this.local, from * 4), q1);
          share(q0, q0, ratio, this.scratch.v1);
          quat.multiply(q0, frame, q0);
          quat.multiply(q0, q0, quat.invert(q1, frame));
          quat.multiply(local, q0, restLocal);
        } else {
          quat.copy(local, restLocal);
        }
      }
      quat.normalize(local, local);
      this.local.set(local, node * 4);
      this.world.set(quat.multiply(q0, parentWorld, local), node * 4);
      out.rotations.set(local, node * 4);
    }

    // The root's travel since its rest, scaled, in its parent's frame
    const { root } = this.spec;
    vec3At(v0, this.sourcePosition, root.source * 3);
    vec3.subtract(v0, v0, this.sourceRestRoot);
    vec3.scale(v0, v0, this.scale);
    const parent = this.parents[root.target];
    if (parent >= 0) {
      vec3.transformQuat(v0, v0, quat.invert(q0, quatAt(q0, this.world, parent * 4)));
    }
    vec3.add(v0, v0, bind[root.target].translation as vec3);
    out.translations.set(v0, root.target * 3);
  }

  // local = rest · swing · twist: the twist (about the segment) goes to the carrier
  private splitRoll(local: quat, restLocal: quat, roll: { carrier: number; axis: vec3 }): void {
    const { q0, q1, q5, v0 } = this.scratch;
    const change = quat.multiply(q0, quat.invert(q1, restLocal), local);
    const along = vec3.dot(vec3.set(v0, change[0], change[1], change[2]), roll.axis);
    const twist = quat.set(
      q1,
      roll.axis[0] * along,
      roll.axis[1] * along,
      roll.axis[2] * along,
      change[3],
    );
    if (quat.length(twist) < 1e-9) quat.identity(twist);
    quat.normalize(twist, twist);
    this.carried.set(twist, this.carriers.get(roll.carrier)! * 4);
    // swing = change · twist⁻¹
    quat.multiply(change, change, quat.invert(q5, twist));
    quat.multiply(local, restLocal, change);
  }

  // World rotations and positions of the source's nodes from its local pose
  private composeSource(pose: LocalPose): void {
    const { q0, q1, v0, v1 } = this.scratch;
    for (const node of this.sourceOrder) {
      const parent = this.sourceParents[node];
      quatAt(q0, pose.rotations, node * 4);
      vec3At(v0, pose.translations, node * 3);
      if (parent >= 0) {
        quatAt(q1, this.sourceWorld, parent * 4);
        vec3.transformQuat(v0, v0, q1);
        vec3.add(v0, v0, vec3At(v1, this.sourcePosition, parent * 3));
        quat.multiply(q0, q1, q0);
      }
      this.sourceWorld.set(quat.normalize(q0, q0), node * 4);
      this.sourcePosition.set(v0, node * 3);
    }
  }
}

/** A model posed through another: its clips play on `source`, and `transfer` carries the pose over. */
export interface PoseProxy {
  source: AnimatedModel;
  transfer: PoseTransfer;
}

// `ratio` of rotation `q` about its own axis (a negative ratio turns the other way)
function share(out: quat, q: quat, ratio: number, axis: vec3): quat {
  if (q[3] < 0) quat.scale(q, q, -1);
  const angle = quat.getAxisAngle(axis, q);
  return quat.setAxisAngle(out, axis, angle * ratio);
}

function restRotation(out: quat, rest: Float32Array, node: number): quat {
  mat4.getRotation(out, mat4At(mat4.create(), rest, node * 16));
  return quat.normalize(out, out);
}

function parentsOf(model: AnimatedModel): Int32Array {
  const nodes = model.nodes ?? [];
  const parents = new Int32Array(nodes.length).fill(-1);
  nodes.forEach((node, i) => node.children.forEach((child) => (parents[child] = i)));
  return parents;
}

function orderOf(model: AnimatedModel): number[] {
  const order: number[] = [];
  const visit = (i: number) => {
    order.push(i);
    (model.nodes ?? [])[i].children.forEach(visit);
  };
  (model.roots ?? []).forEach(visit);
  return order;
}

function depthOf(parents: Int32Array, node: number): number {
  let depth = 0;
  for (let p = parents[node]; p >= 0; p = parents[p]) depth++;
  return depth;
}
