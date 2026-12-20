import { NodeIO } from '@gltf-transform/core';
import { mat4, quat, vec3 } from 'gl-matrix';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createCameraPose } from '@animation/camera/pose';
import { sampleCameraTrack } from '@animation/camera/track';
import { ClipPoseSampler } from '@animation/clip/pose';
import { seenAt } from '@animation/cutscene/evaluate';
import { readCutscene } from '@animation/cutscene/read';
import type { Cutscene, CutsceneActor } from '@animation/cutscene/types';
import { sampleClipStance } from '@animation/locomotion/rootMotion';
import { itemTimeAt } from '@animation/sequence/evaluate';
import type { SequenceItem } from '@animation/sequence/types';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { attachGLTFClips, extractGLTFRig } from '@renderer/assets/gltfAnimations';
import { withGLTFCodecs } from '@renderer/assets/gltfIO';
import { HGRP_CUTSCENE_INDEX, hgrpCutsceneFile, type HGRPCutsceneIndex } from '../formats/cutscene';
import type { HGRPSceneLight } from '../formats/scene';
import { hgrpCameraTrack, type HGRPCameraTrack } from '../readers/cameraTrack';

// Machine-local data (gitignored): the converted asset set
const HGRP = resolve(import.meta.dirname, '../../../web-client/assets/hgrp');
const json = <T>(path: string) => JSON.parse(readFileSync(resolve(HGRP, path), 'utf8')) as T;
const stories = existsSync(resolve(HGRP, HGRP_CUTSCENE_INDEX))
  ? json<HGRPCutsceneIndex>(HGRP_CUTSCENE_INDEX).cutscenes.filter(({ protagonist }) => protagonist)
  : [];

const FRAME = 1 / 30;
// Where each kind's models are; a character's are folders of their own
const LIBRARIES: Partial<Record<CutsceneActor['kind'], string>> = {
  enemy: '_enemies/',
  npc: '_npcs/',
};

// A human body's joints besides the head, for a shot of part of it
const BODY = ['Pelvis', 'Spine2', 'L_Hand', 'R_Hand', 'L_Calf', 'R_Calf', 'L_Foot', 'R_Foot'].map(
  (joint) => `Bip001_${joint}`,
);

// The cut running at `t`, or the last one before it
function cutAt(cuts: readonly SequenceItem[], t: number): SequenceItem | undefined {
  return cuts.filter(({ start }) => start <= t + 1e-4).at(-1);
}

// Where nodes of a staged actor are in the cutscene's frame, from its files alone
async function stagedActor(
  id: string,
  { asset, place, body }: CutsceneActor,
  folder: string,
  names: string[],
) {
  const io = await withGLTFCodecs(new NodeIO());
  const model = extractGLTFRig(
    await io.read(resolve(HGRP, `${folder}${asset}`, `${asset}.glb`)),
  ) as GLTFModel;
  const clips = new Map<string, NonNullable<GLTFModel['animations']>[number]>();
  for (const { source } of body) {
    if (clips.has(source)) continue;
    attachGLTFClips(model, await io.read(resolve(HGRP, hgrpCutsceneFile(id, source))));
    clips.set(source, model.animations!.at(-1)!);
  }
  const nodes = names.map((name) => model.nodes!.findIndex((node) => node.name === name));
  const sampler = new ClipPoseSampler();
  const posed = mat4.create();
  const stance = { translation: vec3.create(), rotation: quat.create() };
  return (cut: SequenceItem, t: number) => {
    const clip = clips.get(cut.source)!;
    const time = itemTimeAt(cut, t);
    sampleClipStance(clip, time, 1, stance);
    return nodes.map((node) => {
      if (node < 0) return undefined;
      sampler.nodeMatrix(model, clip, time, node, posed);
      const at = mat4.getTranslation(vec3.create(), posed);
      vec3.transformQuat(at, at, stance.rotation);
      vec3.add(at, at, stance.translation);
      return vec3.add(at, at, place.position);
    });
  };
}

describe.skipIf(stories.length === 0)('the story cutscenes', () => {
  const cutsceneOf = (id: string): Cutscene =>
    readCutscene(json(hgrpCutsceneFile(id, 'cutscene.json')));

  // The frustum's own arithmetic on the posed skeletons: that cameras and actors share a frame.
  // A shot may look at part of a body, or at the place before anyone is in it
  it.each(stories.map(({ id }) => id))('%s films whoever plays in the shot', async (id) => {
    const { actors, shots, duration } = cutsceneOf(id);
    const seen = new Map(shots.map(({ source }) => [source, new Set<string>()]));
    for (const actor of actors) {
      if (actor.body.length === 0) continue;
      const folder = LIBRARIES[actor.kind] ?? '';
      const { headJoint } = json<{ headJoint?: string }>(`${folder}${actor.asset}/preset.json`);
      const names = headJoint ? [headJoint, ...BODY] : ['Bone01', 'LockPoint'];
      const where = await stagedActor(id, actor, folder, names);
      for (const shot of shots) {
        const track = hgrpCameraTrack(json<HGRPCameraTrack>(hgrpCutsceneFile(id, shot.source)));
        const camera = createCameraPose();
        const end = Math.min(shot.start + shot.out - shot.in, duration);
        for (let t = shot.start; t < end - 1e-4; t += FRAME) {
          if (!seenAt(actor.visible, t)) continue;
          const cut = cutAt(actor.body, t) ?? actor.body[0];
          sampleCameraTrack(track, itemTimeAt(shot, t), camera);
          const half = Math.tan((camera.fov * Math.PI) / 360);
          where(cut, Math.max(t, cut.start)).forEach((at) => {
            if (!at) return;
            vec3.subtract(at, at, camera.position);
            vec3.transformQuat(at, at, quat.invert(quat.create(), camera.rotation));
            const inside =
              Math.abs(at[0]) < at[2] * half * (16 / 9) && Math.abs(at[1]) < at[2] * half;
            if (inside) seen.get(shot.source)!.add(actor.id);
          });
        }
      }
    }
    const [, ...close] = shots;
    for (const { source } of close) expect([...seen.get(source)!], source).not.toEqual([]);
  });

  it.each(stories.map(({ id }) => id))('%s brings the lights it names', (id) => {
    const { lights = [], duration } = cutsceneOf(id);
    if (lights.length === 0) return;
    const held = json<HGRPSceneLight[]>(hgrpCutsceneFile(id, 'lights.json'));
    expect(held.map(({ name }) => name)).toEqual(lights.map(({ source }) => source));
    for (const { visible = [], dimmer } of lights) {
      for (const { start } of visible) expect(start).toBeLessThan(duration);
      if (dimmer) expect(Math.max(...dimmer.values)).toBe(1);
    }
    // One may be laid at nothing, as the game has it, but not all
    expect(Math.max(...held.map(({ intensity }) => intensity))).toBeGreaterThan(0);
  });
});
