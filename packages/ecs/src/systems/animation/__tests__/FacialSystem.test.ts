import { beforeEach, describe, expect, it } from 'vitest';
import {
  ANIM_EMOTION_WEIGHT_HASH,
  attachFacialRig,
  type FacialClip,
  type FacialSampler,
} from '@animation/facial/facial';
import { speechSampler, type SpeechTrack } from '@animation/facial/lipSync';
import { SequenceRun } from '@animation/sequence/evaluate';
import { emptySequence } from '@animation/sequence/types';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import { Mesh3DComponent } from '../../../components/physics/mesh/Mesh3DComponent';
import { AnimCurvesComponent } from '../../../components/rendering/AnimCurvesComponent';
import { AnimGraphComponent } from '../../../components/rendering/AnimGraphComponent';
import { FacialComponent } from '../../../components/rendering/FacialComponent';
import { SequenceComponent } from '../../../components/rendering/SequenceComponent';
import { SkeletonComponent } from '../../../components/rendering/SkeletonComponent';
import type { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import { FacialSystem } from '../FacialSystem';
import { SkeletalAnimationSystem } from '../SkeletalAnimationSystem';

const ASSET = 'facial_actor';
const REST = { t: [0, 0, 0], e: [0, 0, 0], s: [1, 1, 1] };
const held = (...values: number[]) => ({
  input: Float32Array.of(0),
  output: Float32Array.from(values),
  interpolation: 'STEP' as const,
});
const node = (name: string, children: number[]) => ({
  name,
  children,
  translation: [0, 0, 0],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
});
const offset = (bone: number, x: number) => [bone, x, 0, 0, 0, 0, 0, 0, 0, 0];

// The resting face: lid at 1, lips at 1. A clip that acts on the bones holds both at 5
const facialJson = {
  rig: 'test',
  disableBlink: false,
  bones: [
    { node: 'lid', ...REST },
    { node: 'lips', ...REST },
  ],
  ctrls: {
    eye: { region: 'eyeL', bones: [offset(0, 1)] },
    smile: { region: 'mouth', bones: [offset(1, 1)] },
    mouth_a: { region: 'mouth', bones: [offset(1, 10)] },
  },
  emotion: { name: 'idle', pose: { eye: 1, smile: 1 } },
};

const clip = (name: string, facial?: FacialClip) => ({
  name,
  duration: 4,
  channels: [
    { node: 1, path: 'translation', sampler: 0 },
    { node: 2, path: 'translation', sampler: 0 },
  ],
  samplers: [held(5, 0, 0)],
  parameters: facial
    ? []
    : [{ name: 'AnimEmotionWeight', hash: ANIM_EMOTION_WEIGHT_HASH, sampler: held(1) }],
  objects: { activation: [], blendShapes: [] },
  events: [],
  facial,
});

const expression: FacialClip = {
  clip: 'expression',
  duration: 4,
  additive: false,
  override: false,
  pauseAutoBlink: true,
  curves: [
    { ctrl: 'eye', sampler: held(0.25) },
    { ctrl: 'smile', sampler: held(0.5) },
  ],
};

describe('lips over the face of a clip', () => {
  let world: World;
  let entity: Entity;
  let run: SequenceRun;

  // A voice from 1 to 2, its mouth open at 1.5 by 0.6
  const none = new Float32Array(3);
  const said: SpeechTrack = {
    rate: 2,
    weights: { a: Float32Array.of(0, 0.6, 0), i: none, u: none, e: none, o: none },
  };

  const play = (body: string, samplers: { face?: FacialSampler; lip?: FacialSampler }) => {
    const sequence = emptySequence();
    for (const { kind, items } of sequence.tracks) {
      if (kind === 'body') items.push({ source: body, start: 0, in: 0, out: 4 });
      if (kind === 'lip' || kind === 'face') {
        if (samplers[kind]) items.push({ source: kind, start: 1, in: 0, out: 1 });
      }
    }
    run = new SequenceRun(sequence, (source) => source);
    run.facialOf = (source) => samplers[source as 'face' | 'lip'];
    entity.addComponent(
      world.createComponent<SequenceComponent, typeof SequenceComponent>(SequenceComponent, {
        run,
        playing: true,
        camera: false,
      }),
    );
  };
  const at = async (time: number) => {
    run.clock = () => time;
    await world.updateRender(0.1);
    const { translations } = entity.tryGetComponent(SkeletonComponent)!;
    return { lid: translations![3], lips: translations![6] };
  };

  let voice: FacialSampler;
  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new SkeletalAnimationSystem());
    world.addSystem(new FacialSystem());
    const model = {
      nodes: [node('root', [1, 2]), node('lid', []), node('lips', [])],
      roots: [0],
      instances: [],
      meshes: [],
      skins: [],
      animations: [clip('bones'), clip('rig', expression)],
    } as never;
    const rig = attachFacialRig(model, facialJson);
    voice = speechSampler(said, { a: 'mouth_a', i: '', u: '', e: '', o: '' }, rig);
    assetRegistry.register<'gltf'>(ASSET, model, { type: 'gltf', memorySize: 1, dependencies: [] });
    entity = world.createEntity('object');
    entity.addComponent(
      world.createComponent(Mesh3DComponent, {
        descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId: ASSET },
      }),
    );
    for (const type of [
      SkeletonComponent,
      AnimGraphComponent,
      AnimCurvesComponent,
      FacialComponent,
    ]) {
      entity.addComponent(world.createComponent(type as never, {} as never));
    }
    world.addEntity(entity);
  });

  it('take the mouth as far as it opens from a clip that acts on the bones', async () => {
    play('bones', { lip: voice });
    for (const silent of [0.5, 1, 1.999, 2.5]) {
      const { lid, lips } = await at(silent);
      expect(lid).toBe(5);
      expect(lips).toBeCloseTo(5, 1);
    }
    const { lid, lips } = await at(1.5);
    expect(lid).toBe(5);
    expect(lips).toBeCloseTo(0.4 * 5 + 0.6 * 10);
  });

  it('take the mouth as far as it opens from the expression of a clip', async () => {
    play('rig', { lip: voice });
    for (const silent of [0.5, 1, 2.5]) expect(await at(silent)).toEqual({ lid: 0.25, lips: 0.5 });
    const { lid, lips } = await at(1.5);
    expect(lid).toBe(0.25);
    expect(lips).toBeCloseTo(0.4 * 0.5 + 0.6 * 10);
  });

  it('have the mouth whole where they key it', async () => {
    const lip: FacialSampler = {
      regions: new Set(['mouth']),
      pausesBlink: false,
      add: (_, out) => (out[2] += 0.2),
    };
    play('bones', { lip });
    expect(await at(0.5)).toEqual({ lid: 5, lips: 5 });
    const { lid, lips } = await at(1.5);
    expect(lid).toBe(5);
    expect(lips).toBeCloseTo(2);
  });

  it('give the whole face to a face track', async () => {
    const face: FacialSampler = {
      regions: new Set(['eyeL']),
      pausesBlink: true,
      add: (_, out) => (out[0] += 0.75),
    };
    play('bones', { face, lip: voice });
    const { lid, lips } = await at(1.5);
    expect(lid).toBe(0.75);
    expect(lips).toBeCloseTo(0.4 * 1 + 0.6 * 10);
  });
});
