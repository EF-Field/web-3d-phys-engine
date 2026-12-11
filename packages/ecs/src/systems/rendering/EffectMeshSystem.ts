import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { Mesh3DComponent } from '../../components/physics/mesh/Mesh3DComponent';
import { AnimatedMaterialComponent } from '../../components/rendering/AnimatedMaterialComponent';
import { EffectMeshComponent } from '../../components/rendering/EffectMeshComponent';
import { ParticleEffectComponent } from '../../components/rendering/ParticleEffectComponent';
import { VisibilityParentComponent } from '../../components/rendering/VisibilityParentComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { sceneSettings } from '@renderer/webGPU/renderer/sceneSettings';
import { mat4, vec3 } from 'gl-matrix';
import { readActiveCameraFrame } from './cameraFrame';
import { collectCulledLodNodes, effectNodeToRoot } from './particles/effectNodes';
import { EffectPose } from './particles/effectPose';
import { isWithinDistanceLod } from './particles/ParticleEffectSimulation';

/**
 * Draws the mesh renderers of every effect instance (ParticleEffectComponent) as regular glTF
 * mesh entities: one per drawable renderer the effect's resources list, spawned when the effect
 * first appears (or its resources change), placed every frame on the renderer's node — the
 * effect root's world matrix x the node chain, as the particle systems are, posed by the
 * effect's clips when it has any — shown while the effect is on stage (past its delay, before
 * its end), the node chain is active and the renderer enabled (Renderer.enabled, which its clips may switch), and
 * removed with the effect, however it goes. Material properties the effect's clips drive on a
 * renderer go on its entity's AnimatedMaterialComponent. A skinned renderer stands at the
 * effect root instead, its joint palette (EffectMeshComponent.palette) posed from its bones
 * every frame.
 *
 * Runs after SocketSystem has placed the frame's effect roots and before extraction.
 */
export class EffectMeshSystem extends System {
  private readonly identity = mat4.create();
  private readonly root = mat4.create();
  private readonly bone = mat4.create();
  private readonly viewScratch = mat4.create();
  private readonly cameraWorld = mat4.create();
  private readonly cameraPos = vec3.create();
  private readonly skinnedNodeWorld = mat4.create();

  constructor() {
    super('EffectMeshSystem', SystemPriorities.EFFECT_MESH, 'render');
  }

  update(): void {
    const live = new Set<string>();
    const hasCamera = readActiveCameraFrame(
      this.world,
      this.cameraPos,
      this.viewScratch,
      this.cameraWorld,
    );

    for (const entity of this.world.getEntitiesWithComponents([ParticleEffectComponent])) {
      const fx = entity.getComponent<ParticleEffectComponent>(
        ParticleEffectComponent.componentName,
      );
      if (fx.meshes?.resources !== fx.resources) {
        for (const id of fx.meshes?.entities ?? []) this.remove(id);
        fx.meshes = { resources: fx.resources, entities: this.spawn(entity, fx) };
      }
      if (fx.meshes.entities.length === 0) continue;

      const root =
        entity.tryGetComponent(Transform3DComponent)?.getWorldMatrix(this.root) ?? this.identity;
      const sim = fx.simulation;
      const onStage = sim?.onStage ?? true;
      const pose = sim?.pose ? sim : undefined;
      const camPos = hasCamera ? this.cameraPos : undefined;
      const lodVisible = sim
        ? sim.withinDistanceLod(camPos)
        : isWithinDistanceLod(
            fx.effect,
            root[12],
            root[13],
            root[14],
            camPos,
            sceneSettings.worldUnitsPerMetre,
          );
      for (const id of fx.meshes.entities) {
        const mesh = this.world.getEntityById(id);
        if (!mesh) continue;
        live.add(id);
        const node = mesh.getComponent<EffectMeshComponent>(EffectMeshComponent.componentName);
        const transform = mesh.getComponent<Transform3DComponent>(
          Transform3DComponent.componentName,
        );
        const nodeMatrix = node.nodeMatrix;
        const parent = (transform.parentMatrix ??= new Float32Array(16));
        let active: boolean;
        let overrideWorld: mat4 = parent;
        if (node.palette) {
          active = sim ? sim.nodeToRoot(node.node, nodeMatrix) : true;
          mat4.copy(parent, root);
          mat4.multiply(this.skinnedNodeWorld, root, nodeMatrix);
          overrideWorld = this.skinnedNodeWorld;
          if (sim && pose) this.poseSkin(node, (bone, out) => sim.nodeToRoot(bone, out));
        } else if (sim) {
          active = sim.placeNodeWorld(
            node.node,
            root,
            hasCamera ? this.cameraWorld : undefined,
            parent,
            0,
            undefined,
            sceneSettings.worldUnitsPerMetre,
          );
        } else {
          active = true;
          mat4.multiply(parent, root, nodeMatrix);
        }
        const enabled = pose ? pose.enabledAt(node.node, node.restEnabled) : node.restEnabled;
        mesh.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName).visible =
          onStage && active && enabled && lodVisible;
        const animated = mesh.tryGetComponent(AnimatedMaterialComponent);
        if (animated && sim) {
          animated.sampledProperties = sim.meshMaterialOverride(
            node.node,
            overrideWorld,
            camPos,
          );
        }
      }
    }

    // A mesh whose effect is gone (removed by its spawner, or replaced by another load)
    const orphans = this.world
      .getEntitiesWithComponents([EffectMeshComponent])
      .filter((mesh) => !live.has(mesh.id));
    for (const mesh of orphans) this.world.removeEntity(mesh);
  }

  private spawn(effectEntity: Entity, fx: ParticleEffectComponent): string[] {
    const world = this.world;
    const ids: string[] = [];
    const pose =
      fx.simulation?.pose ?? (EffectPose.animates(fx.effect) ? new EffectPose(fx.effect) : undefined);
    const culledLod = collectCulledLodNodes(fx.effect);
    for (const { renderer, assetId } of fx.resources.meshRenderers ?? []) {
      const def = fx.effect.meshRenderers[renderer];
      if (!def || culledLod.has(def.node)) continue;
      const nodeMatrix = mat4.create();
      const { active } = effectNodeToRoot(fx.effect, def.node, nodeMatrix);
      if (!(pose ? pose.canBeActive(def.node) : active)) continue;
      const rest = def.enabled !== false;
      if (!(pose ? pose.canBeEnabled(def.node, rest) : rest)) continue;

      const mesh = world.createEntity('object');
      const skin = def.skin;
      mesh.setLabel(
        `${effectEntity.getLabel() || effectEntity.id}/${fx.effect.nodes[def.node]?.name ?? def.node}`,
      );
      mesh.addComponent(
        world.createComponent(Mesh3DComponent, {
          descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId },
        }),
      );
      mesh.addComponent(
        world.createComponent(Transform3DComponent, {
          position: [0, 0, 0],
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
        }),
      );
      // Shown once placed, on this frame's update; carries VFXSortingOrder / m_SortingOrder
      mesh.addComponent(
        world.createComponent(MeshRenderComponent, {
          visible: false,
          renderOrder: def.sortingOrder ?? 0,
        }),
      );
      mesh.addComponent(
        world.createComponent(VisibilityParentComponent, { parent: effectEntity.id }),
      );
      mesh.addComponent(
        world.createComponent(EffectMeshComponent, {
          effect: effectEntity.id,
          node: def.node,
          nodeMatrix,
          skin,
          enabled: rest,
        }),
      );
      if (skin && !pose) {
        // A still effect's bones stand where they rest: posed once
        this.poseSkin(
          mesh.getComponent<EffectMeshComponent>(EffectMeshComponent.componentName),
          (bone, out) => effectNodeToRoot(fx.effect, bone, out),
        );
      }
      const needsMaterialOverride =
        Boolean(pose?.drivesMaterial(def.node)) ||
        Boolean(fx.effect.logic?.autoFade) ||
        Boolean(fx.effect.sequenceFrames?.length) ||
        Boolean(fx.effect.backFaceHides?.length);
      if (needsMaterialOverride) {
        mesh.addComponent(world.createComponent(AnimatedMaterialComponent, {}));
      }
      world.addEntity(mesh);
      ids.push(mesh.id);
    }
    return ids;
  }

  // The joint palette of a skinned renderer: each bone's transform to the effect root (by
  // `toRoot`) x its bind pose
  private poseSkin(node: EffectMeshComponent, toRoot: (bone: number, out: mat4) => void): void {
    const { bones, bindPoses, palette } = node;
    if (!bindPoses || !palette) return;
    bones.forEach((bone, i) => {
      toRoot(bone, this.bone);
      const at = i * 16;
      const out = palette.subarray(at, at + 16);
      mat4.multiply(out, this.bone, bindPoses.subarray(at, at + 16));
    });
  }

  private remove(id: string): void {
    const entity = this.world.getEntityById(id);
    if (entity) this.world.removeEntity(entity);
  }
}
