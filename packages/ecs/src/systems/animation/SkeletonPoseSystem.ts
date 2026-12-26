import { Mesh3DComponent } from '../../components/physics/mesh/Mesh3DComponent';
import { PoseSourceComponent } from '../../components/rendering/PoseSourceComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { System } from '@ecs/core/ecs/System';
import { GLTFModel } from '@renderer/assets/GltfModel';
import { mat4At } from '@animation/math';
import { composeDerivedNodes, RigNode } from '@animation/rig';
import { mat4, quat, vec3 } from 'gl-matrix';
import { framesFromSource, nodesByName, poseFromSource } from './poseFromSource';
import { resolveGLTFModel } from './skeletonModel';

/**
 * Turns the local pose (SkeletalAnimationSystem, then the layers that edit it) into world
 * matrices and per-skin joint palettes.
 *
 * The palette (worldMatrix(joint) * inverseBindMatrix) is the whole output — the renderer
 * uploads it verbatim, and the shader's linear-blend skinning is the only other half.
 */
export class SkeletonPoseSystem extends System {
  private readonly scratchLocal = mat4.create();
  private readonly scratchTranslation = vec3.create();
  private readonly scratchRotation = quat.create();
  private readonly scratchScale = vec3.create();
  private readonly scratchParent = mat4.create();
  private readonly scratchWorld = mat4.create();
  private readonly scratchJointWorld = mat4.create();
  private readonly scratchInverseBind = mat4.create();
  private readonly stack: number[] = [];
  private readonly parents: number[] = [];
  // A posed model's nodes by its source model's (nodesByName), those that follow, with what the
  // table was made for
  private readonly nodeMaps = new WeakMap<
    PoseSourceComponent,
    {
      target: GLTFModel;
      source: GLTFModel;
      follows?: (name: string) => boolean;
      nodes: Int32Array;
      frames: (quat | undefined)[];
    }
  >();

  constructor() {
    super('SkeletonPoseSystem', SystemPriorities.SKELETON_POSE, 'render');
  }

  update(): void {
    const entities = this.world.getEntitiesWithComponents([SkeletonComponent, Mesh3DComponent]);
    for (const entity of entities) {
      const skeleton = entity.getComponent<SkeletonComponent>(SkeletonComponent.componentName);
      const model = resolveGLTFModel(entity);
      if (!skeleton?.initialized || !model?.nodes || !model.roots) {
        continue;
      }
      const poseSource = entity.tryGetComponent(PoseSourceComponent);
      if (poseSource) this.takePose(poseSource, skeleton, model);
      this.composeWorldMatrices(skeleton, model.nodes, model.roots);
      composeDerivedNodes(model, skeleton.worldMatrices!);
      this.composePalettes(skeleton, model);
    }
  }

  // The local pose its source entity's skeleton holds this frame, final by now (the layers ran)
  private takePose(poseSource: PoseSourceComponent, skeleton: SkeletonComponent, model: GLTFModel) {
    const entity = this.world.getEntityById(poseSource.source);
    const sourceSkeleton = entity?.tryGetComponent(SkeletonComponent);
    const sourceModel = entity && resolveGLTFModel(entity);
    if (!sourceSkeleton?.initialized || !sourceModel?.nodes) return;
    // By the component, which is one pairing of models and one choice of the nodes that follow
    let map = this.nodeMaps.get(poseSource);
    if (map?.target !== model || map.source !== sourceModel || map.follows !== poseSource.follows) {
      const nodes = nodesByName(model.nodes!, sourceModel.nodes);
      const { follows } = poseSource;
      if (follows) model.nodes!.forEach((node, i) => !follows(node.name) && (nodes[i] = -1));
      const frames = framesFromSource(model.nodes!, sourceModel.nodes, nodes);
      map = { target: model, source: sourceModel, follows, nodes, frames };
      this.nodeMaps.set(poseSource, map);
    }
    poseFromSource(
      {
        translations: skeleton.translations!,
        rotations: skeleton.rotations!,
        scales: skeleton.scales!,
      },
      model.nodes!,
      {
        translations: sourceSkeleton.translations!,
        rotations: sourceSkeleton.rotations!,
        scales: sourceSkeleton.scales!,
      },
      sourceModel.nodes,
      map.nodes,
      map.frames,
    );
  }

  /**
   * Compose local TRS down the hierarchy. Iterative depth-first from the scene roots — a
   * glTF node graph is a forest, and recursion depth on a 300-bone rig is not worth the
   * call frames.
   */
  private composeWorldMatrices(
    skeleton: SkeletonComponent,
    nodes: RigNode[],
    roots: number[],
  ): void {
    const world = skeleton.worldMatrices!;
    const { stack, parents } = this;
    for (const root of roots) {
      stack.push(root);
      parents.push(-1);
    }

    while (stack.length > 0) {
      const index = stack.pop()!;
      const parent = parents.pop()!;

      vec3.set(
        this.scratchTranslation,
        skeleton.translations![index * 3],
        skeleton.translations![index * 3 + 1],
        skeleton.translations![index * 3 + 2],
      );
      quat.set(
        this.scratchRotation,
        skeleton.rotations![index * 4],
        skeleton.rotations![index * 4 + 1],
        skeleton.rotations![index * 4 + 2],
        skeleton.rotations![index * 4 + 3],
      );
      vec3.set(
        this.scratchScale,
        skeleton.scales![index * 3],
        skeleton.scales![index * 3 + 1],
        skeleton.scales![index * 3 + 2],
      );
      mat4.fromRotationTranslationScale(
        this.scratchLocal,
        this.scratchRotation,
        this.scratchTranslation,
        this.scratchScale,
      );

      if (parent < 0) {
        world.set(this.scratchLocal, index * 16);
      } else {
        mat4.multiply(
          this.scratchWorld,
          mat4At(this.scratchParent, world, parent * 16),
          this.scratchLocal,
        );
        world.set(this.scratchWorld, index * 16);
      }

      for (const child of nodes[index].children) {
        stack.push(child);
        parents.push(index);
      }
    }
  }

  private composePalettes(skeleton: SkeletonComponent, model: GLTFModel): void {
    const skins = model.skins ?? [];
    for (let s = 0; s < skins.length; s++) {
      const skin = skins[s];
      const palette = skeleton.palettes[s];
      for (let j = 0; j < skin.joints.length; j++) {
        mat4.multiply(
          this.scratchWorld,
          mat4At(this.scratchJointWorld, skeleton.worldMatrices!, skin.joints[j] * 16),
          mat4At(this.scratchInverseBind, skin.inverseBindMatrices, j * 16),
        );
        palette.set(this.scratchWorld, j * 16);
      }
    }
  }
}
