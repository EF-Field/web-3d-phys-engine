import type { AnimPoseTarget, PoseAccumulator } from '@animation/graph/accumulator';
import type { PoseInertializer } from '@animation/graph/inertialization';
import { Component } from '@ecs/core/ecs/Component';

/**
 * Skeletal pose of a glTF-sourced skinned model: what SkeletalAnimationSystem and the layers
 * after it write each frame, and what SkeletonPoseSystem composes. What the skeleton plays is
 * the entity's AnimGraphComponent. Buffers are allocated lazily by SkeletalAnimationSystem once
 * the asset is resolvable — their sizes come from the document's node and joint counts, so the
 * component cannot size them at construction.
 *
 * Beside the buffers it keeps what blends them across frames, for the model the animation plays
 * on: the accumulator, the decay of an inertial cut and, for an entity posed through another
 * model (GLTFModel.proxy), the pose on that model. They belong to the entity, so a pooled
 * component taken by another entity starts without them.
 */
export class SkeletonComponent extends Component {
  static componentName = 'Skeleton';

  // Local pose, one entry per document node, initialized from the bind pose and overwritten
  // by the animation channels each frame. Kept as TRS because channels drive them separately.
  translations?: Float32Array; // 3 per node
  rotations?: Float32Array; // 4 per node, quaternion xyzw
  scales?: Float32Array; // 3 per node

  worldMatrices?: Float32Array; // 16 per node, composed down the hierarchy

  // One joint palette per document skin: worldMatrix(joint) * inverseBindMatrix(joint).
  // Uploaded verbatim as the skinning storage buffer.
  palettes: Float32Array[] = [];

  // Morph weights per mesh instance (GLTFModel.instances order), present only for an instance
  // whose mesh has morph targets. Reset to the mesh's default weights every frame, like the
  // local pose, so a layer that adds to them (the face rig's blendshapes) never accumulates.
  morphWeights: (Float32Array | undefined)[] = [];

  // Per document node, whether its object is active (GameObject.m_IsActive): 1 unless a clip
  // playing this frame switches it off. Reset every frame, like the local pose.
  nodeActive?: Uint8Array;

  // Built by SkeletalAnimationSystem for `accumulator.model`; all three are replaced together
  // when the model the animation plays on changes
  accumulator?: PoseAccumulator;
  inertializer?: PoseInertializer;
  sourceTarget?: AnimPoseTarget;

  constructor() {
    super(SkeletonComponent.componentName);
  }

  /** Whether the node's object is active this frame; true before the first pose. */
  isNodeActive(node: number): boolean {
    return this.nodeActive === undefined || this.nodeActive[node] !== 0;
  }

  get initialized(): boolean {
    return this.worldMatrices !== undefined;
  }

  recreate(): void {
    this.reset();
  }

  reset(): void {
    super.reset();
    this.nodeActive = undefined;
    this.translations = undefined;
    this.rotations = undefined;
    this.scales = undefined;
    this.worldMatrices = undefined;
    this.palettes = [];
    this.morphWeights = [];
    this.accumulator = undefined;
    this.inertializer = undefined;
    this.sourceTarget = undefined;
  }
}
