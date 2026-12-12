import { Mesh3DComponent } from '../../components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { AnimCurvesComponent } from '../../components/rendering/AnimCurvesComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { WindComponent } from '../../components/environment/WindComponent';
import { ClothComponent } from '../../components/rendering/ClothComponent';
import { ParticleEffectComponent } from '../../components/rendering/ParticleEffectComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { Entity } from '@ecs/core/ecs/Entity';
import { System } from '@ecs/core/ecs/System';
import type { ClothRig } from '@animation/cloth/cloth';
import type { AnimationClip } from '@animation/clip/types';
import { clothSkinEntries, poseClothColliders, poseClothParticles } from '@animation/cloth/cloth';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import type { ClothJob, ClothPalette } from '@renderer/frame/types';
import { mat4, quat, vec3 } from 'gl-matrix';
import { resolveGLTFModel } from './skeletonModel';

const IDENTITY = quat.create();
// Below this the weight curve says nothing, and the cloth returns to full simulation
const WEIGHT_UNSET = 1e-6;
// Per second, the share of the way to the curve's target the shown weight covers: fading the
// simulation out is gentler than bringing it back
const WEIGHT_RISE_RATE = 8;
const WEIGHT_FALL_RATE = 6;

/**
 * Hands each character's bone cloth (ClothComponent, `model.cloth`) its frame: the animated
 * pose of the cloth bones and the colliders' nodes, how the character itself moved since the
 * last frame, and how freely the simulation moves. The renderer's cloth stage simulates it on
 * the GPU and writes the result into the skins' palettes, so nothing here reads it back: the
 * CPU skeleton keeps the animated pose of the cloth bones.
 *
 * After every system that poses the skeleton or moves the character, so both are final.
 *
 * It runs on the presentation clock: while the world's time is stopped the pose and the
 * character hold still, and the cloth keeps settling onto them at the frame's pace. Otherwise
 * it steps with the world's time, scale included.
 */
export class ClothSystem extends System {
  // Per rig and clip, which particles the clip animates: the weight curve asks the garment to
  // keep to the clip's animation, and a bone the clip does not animate has none to keep to (a
  // clip made for another character leaves this one's garments at their bind pose). A bone is
  // animated when the clip keys it or a bone above it in its chain; a derived bone when both its
  // sources are. Derived from the assets alone, so it is shared by every entity of the rig.
  private readonly animatedParticles = new WeakMap<ClothRig, WeakMap<AnimationClip, Uint8Array>>();
  private readonly world4 = mat4.create();
  private readonly inverse = mat4.create();
  private readonly delta = mat4.create();
  private readonly rotation = quat.create();
  private readonly translation = vec3.create();
  private readonly clothWorldPos = vec3.create();
  private readonly windMotorAccum = vec3.create();

  constructor() {
    super('ClothSystem', SystemPriorities.CLOTH, 'render', { clock: 'presentation' });
  }

  update(frameDelta: number): void {
    const step = this.world.simulationStep(frameDelta);
    const deltaTime = step > 0 ? step : frameDelta;
    const wind = this.world
      .getEntitiesWithComponents([WindComponent])[0]
      ?.getComponent<WindComponent>(WindComponent.componentName);
    const windEffectSims = this.world
      .getEntitiesWithComponents([ParticleEffectComponent])
      .flatMap((e) => {
        const sim = e.getComponent<ParticleEffectComponent>(ParticleEffectComponent.componentName)
          .simulation;
        return sim?.hasWindMotors ? [sim] : [];
      });
    const entities = this.world.getEntitiesWithComponents([
      ClothComponent,
      SkeletonComponent,
      Transform3DComponent,
    ]);
    for (const entity of entities) {
      const cloth = entity.getComponent<ClothComponent>(ClothComponent.componentName);
      const skeleton = entity.getComponent<SkeletonComponent>(SkeletonComponent.componentName);
      const model = resolveGLTFModel(entity);
      const rig = model?.cloth;
      if (!cloth.enabled || !rig || !skeleton.initialized) {
        // Stale once it resumes: the next frame restarts from the animated pose
        cloth.hasPrevious = false;
        continue;
      }
      const job = (cloth.job ??= this.createJob(entity, model, rig));
      this.fill(job, entity, model, cloth, skeleton, deltaTime);
      const speed = wind?.speed ?? 0;
      const direction = wind?.direction ?? [0, 0, 0];
      job.wind[0] = direction[0] * speed;
      job.wind[1] = direction[1] * speed;
      job.wind[2] = direction[2] * speed;
      if (windEffectSims.length > 0) {
        // Sum active HGWindMotor impulses at the character's world position (in m/s, matching WindComponent).
        mat4.getTranslation(this.clothWorldPos, this.world4);
        vec3.set(this.windMotorAccum, 0, 0, 0);
        for (let i = 0; i < windEffectSims.length; i++) {
          windEffectSims[i].sampleWindMotors(this.clothWorldPos, this.windMotorAccum);
        }
        job.wind[0] += this.windMotorAccum[0];
        job.wind[1] += this.windMotorAccum[1];
        job.wind[2] += this.windMotorAccum[2];
      }
      job.wind[3] = this.world.simulationTime;
    }
  }

  private createJob(entity: Entity, model: GLTFModel, rig: ClothRig): ClothJob {
    const palettes: ClothPalette[] = [];
    (model.skins ?? []).forEach((skin, skinIndex) => {
      const entries = clothSkinEntries(rig, skin.joints);
      if (entries.length === 0) return;
      const inverseBinds = new Float32Array(entries.length * 8);
      for (let i = 0; i < entries.length; i += 2) {
        const joint = entries[i + 1];
        inverseBinds.set(skin.inverseBindMatrices.subarray(joint * 16, joint * 16 + 16), i * 8);
      }
      palettes.push({
        skinIndex,
        skinKey: `gltf_${entity.id}_s${skinIndex}`,
        matrices: new Float32Array(0),
        entries,
        inverseBinds,
      });
    });
    return {
      entityId: entity.numericId,
      assetId: entity.getComponent<Mesh3DComponent>(Mesh3DComponent.componentName).descriptor
        .assetId!,
      rig,
      anim: new Float32Array(rig.particleCount * 16),
      colliders: new Float32Array(rig.colliders.count * 8),
      previousColliders: new Float32Array(rig.colliders.count * 8),
      inertiaRotation: new Float32Array([0, 0, 0, 1]),
      inertiaTranslation: new Float32Array(3),
      worldToModel: new Float32Array([0, 0, 0, 1]),
      wind: new Float32Array(4),
      dt: 0,
      swingDamping: 1,
      weights: new Float32Array(rig.particleCount).fill(1),
      reset: true,
      palettes,
    };
  }

  private fill(
    job: ClothJob,
    entity: Entity,
    model: GLTFModel,
    cloth: ClothComponent,
    skeleton: SkeletonComponent,
    deltaTime: number,
  ): void {
    const { rig } = job;
    const world = skeleton.worldMatrices!;
    poseClothParticles(rig, world, job.anim);
    [job.colliders, job.previousColliders] = [job.previousColliders, job.colliders];
    poseClothColliders(rig, world, job.colliders);
    for (const palette of job.palettes) palette.matrices = skeleton.palettes[palette.skinIndex];

    const current = entity
      .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
      .getWorldMatrix(this.world4);
    mat4.invert(this.inverse, current);
    mat4.getRotation(this.rotation, this.inverse);
    job.worldToModel.set(this.rotation);

    // Where a world-fixed point of last frame now sits in model space: last world, then this
    // frame's inverse
    let reset = !cloth.hasPrevious;
    if (cloth.hasPrevious) {
      mat4.multiply(this.delta, this.inverse, cloth.previousWorld);
      mat4.getRotation(this.rotation, this.delta);
      mat4.getTranslation(this.translation, this.delta);
      job.inertiaRotation.set(this.rotation);
      job.inertiaTranslation.set(this.translation);
      reset =
        vec3.length(this.translation) > rig.teleportDistance ||
        quat.getAngle(this.rotation, IDENTITY) > rig.teleportRotation;
    }
    if (reset) {
      job.inertiaRotation.set([0, 0, 0, 1]);
      job.inertiaTranslation.fill(0);
    }
    mat4.copy(cloth.previousWorld, current);
    cloth.hasPrevious = true;

    const curves = entity.tryGetComponent(AnimCurvesComponent)?.values;
    const value =
      cloth.weightCurve === undefined ? 0 : Math.abs(curves?.get(cloth.weightCurve) ?? 0);
    const target = value < WEIGHT_UNSET ? 1 : Math.min(value, 1);
    if (reset) {
      cloth.weight = target;
    } else {
      const rate = target < cloth.weight ? WEIGHT_FALL_RATE : WEIGHT_RISE_RATE;
      cloth.weight += (target - cloth.weight) * Math.min(rate * deltaTime, 1);
    }
    const clip = entity.tryGetComponent(AnimGraphComponent)?.current?.clip;
    if (clip && cloth.weight < 1) {
      const animated = this.animatedBy(rig, model, clip);
      for (let i = 0; i < rig.particleCount; i++) job.weights[i] = animated[i] ? cloth.weight : 1;
    } else {
      job.weights.fill(1);
    }
    if (reset) job.previousColliders.set(job.colliders);
    job.dt = deltaTime;
    job.swingDamping = cloth.swingDamping;
    job.reset = reset;
  }

  private animatedBy(rig: ClothRig, model: GLTFModel, clip: AnimationClip): Uint8Array {
    let byClip = this.animatedParticles.get(rig);
    if (!byClip) this.animatedParticles.set(rig, (byClip = new WeakMap()));
    let animated = byClip.get(clip);
    if (!animated) {
      const keyed = new Set(clip.channels.map((channel) => channel.node));
      for (const d of model.derivedNodes ?? []) {
        if (keyed.has(d.a) && keyed.has(d.b)) keyed.add(d.node);
      }
      // Parents come before their children
      const flags = new Uint8Array(rig.particleCount);
      for (let i = 0; i < rig.particleCount; i++) {
        const parent = rig.parent[i];
        flags[i] = keyed.has(rig.node[i]) || (parent >= 0 && flags[parent] === 1) ? 1 : 0;
      }
      byClip.set(clip, (animated = flags));
    }
    return animated;
  }
}
