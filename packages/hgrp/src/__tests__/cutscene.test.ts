import { NodeIO } from '@gltf-transform/core';
import { mat4, quat, vec3 } from 'gl-matrix';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createCameraPose } from '@animation/camera/pose';
import { sampleCameraTrack } from '@animation/camera/track';
import { ClipPoseSampler } from '@animation/clip/pose';
import type { AnimationClip } from '@animation/clip/types';
import { readCutscene } from '@animation/cutscene/read';
import type { CutsceneActor } from '@animation/cutscene/types';
import { ANIM_EMOTION_WEIGHT_HASH } from '@animation/facial/facial';
import { sampleClipStance } from '@animation/locomotion/rootMotion';
import { itemTimeAt } from '@animation/sequence/evaluate';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { attachGLTFClips, extractGLTFRig } from '@renderer/assets/gltfAnimations';
import { withGLTFCodecs } from '@renderer/assets/gltfIO';
import { hgrpAssetKind } from '../assets/manifest';
import {
  HGRP_CUTSCENE_INDEX,
  HGRP_CUTSCENE_INDEX_SCHEMA,
  hgrpCutsceneFile,
  type HGRPCutsceneIndex,
} from '../formats/cutscene';
import { hgrpCameraTrack, type HGRPCameraTrack } from '../readers/cameraTrack';
import { hgrpPerformedClip } from '../readers/performedClip';

// Machine-local data (gitignored): the converted asset set
const HGRP = resolve(import.meta.dirname, '../../../web-client/assets/hgrp');
const json = <T>(path: string) => JSON.parse(readFileSync(resolve(HGRP, path), 'utf8')) as T;
const present = existsSync(resolve(HGRP, HGRP_CUTSCENE_INDEX));
const index = present ? json<HGRPCutsceneIndex>(HGRP_CUTSCENE_INDEX) : undefined;
const cutsceneOf = (id: string) => readCutscene(json(hgrpCutsceneFile(id, 'cutscene.json')));

// Where each kind's models are; a character's are folders of their own
const LIBRARIES: Partial<Record<CutsceneActor['kind'], string>> = {
  enemy: '_enemies/',
  npc: '_npcs/',
};

const published = (path: string) => existsSync(resolve(HGRP, path)) && !!hgrpAssetKind(path);

// The file a body source plays from: the cutscene's own, else the pool's
function bodyFile(id: string, asset: string, source: string): string | undefined {
  const own = hgrpCutsceneFile(id, source);
  return [own, `${asset}/clips/${source}.glb`].find(published);
}

describe.skipIf(!present)('the cooked cutscenes', () => {
  it('read, agree with the index and name only what the set holds', () => {
    expect(index!.schemaVersion).toBe(HGRP_CUTSCENE_INDEX_SCHEMA);
    const lost: string[] = [];
    const effects = json<{ packs: Record<string, string> }>('_vfx/packs/index.json').packs;
    for (const row of index!.cutscenes) {
      const cutscene = cutsceneOf(row.id);
      expect(row.file).toBe(`${row.id}/cutscene.json`);
      expect([cutscene.id, cutscene.duration]).toEqual([row.id, row.duration]);
      const performers = cutscene.actors.filter(({ kind }) => kind !== 'effect');
      // A piece of the scene, a model of the cutscene's own, is nobody who plays in it
      const pieces = new Set(performers.filter(({ asset }) => asset.startsWith('props/')));
      const cast = performers.filter((actor) => !pieces.has(actor));
      expect(cast.map(({ asset }) => asset)).toEqual(row.actors);
      for (const { asset } of pieces) {
        if (!published(hgrpCutsceneFile(row.id, asset))) lost.push(`${row.id}: ${asset}`);
      }
      for (const { kind, asset, carriedBy, looks = [] } of cutscene.actors) {
        if (kind === 'effect' && !effects[asset]) lost.push(`${row.id}: ${asset}`);
        if (carriedBy && !performers.some(({ id }) => id === carriedBy.actor)) {
          lost.push(`${row.id}: ${asset} on ${carriedBy.actor}`);
        }
        for (const { effect } of looks) {
          if (!published(`_vfx/entity/${effect}.entity.json`)) lost.push(`${row.id}: ${effect}`);
        }
      }
      for (const { kind, asset, body } of cast) {
        const folder = `${LIBRARIES[kind] ?? ''}${asset}`;
        if (!published(`${folder}/${asset.split('/').pop()}.glb`)) lost.push(`${row.id}: ${asset}`);
        for (const { source } of body) {
          if (!bodyFile(row.id, asset, source)) lost.push(`${row.id}: ${source}`);
        }
      }
      for (const { source } of [...cutscene.shots, ...cutscene.sounds]) {
        if (!published(hgrpCutsceneFile(row.id, source))) lost.push(`${row.id}: ${source}`);
      }
      for (const { source, out } of cutscene.shots) {
        const track = json<HGRPCameraTrack>(hgrpCutsceneFile(row.id, source));
        expect(track.fov, `${row.id} lens`).toHaveLength(track.frameCount);
        // A camera may be held past its last frame, or left before it
        expect(out, `${row.id} shot`).toBeGreaterThan(0);
      }
    }
    expect(lost).toEqual([]);
  });

  // The frustum's own arithmetic on the posed skeleton: that the camera's frame is the actor's,
  // and the two start together. A shot may open off the face and find it
  it('film the performer: the head before the camera, and in the picture but for an opening', async () => {
    const io = await withGLTFCodecs(new NodeIO());
    const lost: string[] = [];
    for (const { id, kind } of index!.cutscenes) {
      if (kind !== 'gacha') continue;
      const { actors, shots, duration } = cutsceneOf(id);
      const [{ asset, body }] = actors;
      const model = extractGLTFRig(
        await io.read(resolve(HGRP, asset, `${asset}.glb`)),
      ) as GLTFModel;
      attachGLTFClips(model, await io.read(resolve(HGRP, bodyFile(id, asset, body[0].source)!)));
      const clip = model.animations![0];
      const { headJoint } = json<{ headJoint: string }>(`${asset}/preset.json`);
      const nodeOf = (name: string) => model.nodes!.findIndex((node) => node.name === name);
      const track = hgrpCameraTrack(json<HGRPCameraTrack>(hgrpCutsceneFile(id, shots[0].source)));

      const sampler = new ClipPoseSampler();
      const posed = mat4.create();
      const stance = { translation: vec3.create(), rotation: quat.create() };
      const camera = createCameraPose();
      const at = vec3.create();
      // Where a node is in a 16:9 picture: ±1 at its edges, and its depth
      const picture = (node: number, t: number) => {
        const time = itemTimeAt(body[0], t);
        sampler.nodeMatrix(model, clip, time, node, posed);
        sampleClipStance(clip, time, 1, stance);
        vec3.transformQuat(at, mat4.getTranslation(at, posed), stance.rotation);
        vec3.add(at, at, stance.translation);
        sampleCameraTrack(track, itemTimeAt(shots[0], t), camera);
        vec3.subtract(at, at, camera.position);
        vec3.transformQuat(at, at, quat.invert(quat.create(), camera.rotation));
        const half = at[2] * Math.tan((camera.fov * Math.PI) / 360);
        const inside = Math.abs(at[0]) < half * (16 / 9) && Math.abs(at[1]) < half;
        return { depth: at[2], inside: at[2] > 0 && inside };
      };
      const head = nodeOf(headJoint);
      const hips = nodeOf('Bip001_Pelvis');
      let frames = 0;
      let seen = 0;
      for (let t = 0; t <= duration; t += 1 / 30) {
        const face = picture(head, t);
        frames++;
        if (face.inside) seen++;
        if (!(face.depth > 0)) lost.push(`${id} ${t.toFixed(2)}s: behind the camera`);
        // Pelica's opens on her hips and rises to the face
        if (id === 'gacha_pelica' && !face.inside && !picture(hips, t).inside) {
          lost.push(`${id} ${t.toFixed(2)}s: out of the picture`);
        }
      }
      if (seen / frames < 0.75) lost.push(`${id}: the head in ${seen} of ${frames} frames`);
    }
    expect(lost).toEqual([]);
  });
});

describe('a clip as a cutscene plays it', () => {
  const still = new Float32Array([0, 0, 0, 0, 0, 0]);
  const clip = (nodes: number[]): AnimationClip => ({
    name: 'act',
    duration: 1,
    channels: nodes.map((node, sampler) => ({ node, path: 'translation', sampler })),
    samplers: nodes.map(() => ({
      input: new Float32Array([0, 1]),
      output: still,
      interpolation: 'LINEAR',
    })),
    parameters: [],
    objects: { activation: [], blendShapes: [] },
    events: [],
  });
  const rig = { nodes: new Int32Array([5, 6, 7]) };
  const actsFace = ({ parameters }: AnimationClip) =>
    parameters.some(({ hash }) => hash === ANIM_EMOTION_WEIGHT_HASH);

  it('keeps the face it keys, and gives it up where it keys little of it', () => {
    expect(actsFace(hgrpPerformedClip(clip([1, 5, 6]), 'n', rig))).toBe(true);
    expect(actsFace(hgrpPerformedClip(clip([1, 5]), 'n', rig))).toBe(false);
    expect(actsFace(hgrpPerformedClip(clip([1, 5, 6]), 'n', undefined))).toBe(false);
  });

  it('is told apart as a cutscene clip', () => {
    expect([...hgrpPerformedClip(clip([1]), 'n', rig).tags!]).toEqual(['cutscene']);
  });

  it('leaves the clip it is made of alone', () => {
    const source = clip([5, 6, 7]);
    hgrpPerformedClip(source, 'n', rig);
    expect(source.parameters).toEqual([]);
    expect(source.tags).toBeUndefined();
  });
});
