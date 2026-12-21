import { Document, NodeIO } from '@gltf-transform/core';
import { mat4, quat, vec3 } from 'gl-matrix';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { clipTimeAt } from '@animation/clip/pose';
import type { AnimationClip } from '@animation/clip/types';
import type { GLTFModel } from '../GltfModel';
import { withGLTFCodecs } from '../gltfIO';
import { attachGLTFClips, extractGLTFRig } from '../gltfAnimations';
import { nodePaths } from '@animation/rig';
import { sampleAnimationSampler } from '@animation/clip/sampler';
import {
  attachHumanoidRig,
  poseHumanoidClip,
  type HumanoidModelBinding,
} from '@animation/humanoid/binding';

// The mounts hgrp-cook convert writes (attachments.mjs), checked on the machine-local
// assets when present: a prop grafted into the character glb and animated by the clip its own
// Animator plays in the state the character plays (animator.json), on the same clock as the
// character clip, and a weapon of the library placed on its
// socket the way the engine places it (SocketSystem: the posed socket node x the socket
// transform x the weapon model). Each pose is built the way the engine poses a character —
// rest TRS, the clip's channels, the humanoid body solved from its muscles.
const root = resolve(__dirname, '../../../../web-client/assets/hgrp');

interface Layout {
  mounts: { name: string; path: string }[];
  weapon?: { type: string; default: string; sockets: { path: string; socket: number[] }[] };
}

function characterFiles(actor: string, clip: string) {
  const folder = resolve(root, actor);
  return {
    model: resolve(folder, `${actor}.glb`),
    avatar: resolve(folder, 'avatar.json'),
    binding: resolve(folder, 'avatar.binding.json'),
    layout: resolve(folder, 'attachments.json'),
    animator: resolve(folder, 'animator.json'),
    clip: resolve(folder, `clips/${clip}.glb`),
  };
}

interface AnimatorFile {
  states: {
    clip: string;
    props: { mount: string; clip: string | null; loop: boolean; speed: number }[];
  }[];
}

const present = (files: Record<string, string>) =>
  Object.values(files).every((file) => existsSync(file));

class PosedCharacter {
  model!: GLTFModel;
  binding!: HumanoidModelBinding;
  clip!: AnimationClip;
  // The props' clips of the state the clip plays as (its first), by mount
  props = new Map<string, { clip: AnimationClip; loop: boolean; speed: number }>();
  paths!: Map<string, number>;
  layout!: Layout;
  doc!: Document;

  async load(files: ReturnType<typeof characterFiles>): Promise<void> {
    const io = await withGLTFCodecs(new NodeIO());
    this.doc = await io.read(files.model);
    this.model = extractGLTFRig(this.doc) as GLTFModel;
    this.binding = attachHumanoidRig(
      this.model,
      JSON.parse(readFileSync(files.avatar, 'utf8')),
      JSON.parse(readFileSync(files.binding, 'utf8')),
    );
    attachGLTFClips(this.model, await io.read(files.clip));
    this.clip = this.model.animations![0];
    this.paths = nodePaths(this.model.nodes!, this.model.roots!);
    this.layout = JSON.parse(readFileSync(files.layout, 'utf8'));
    const animator: AnimatorFile = JSON.parse(readFileSync(files.animator, 'utf8'));
    const clipName = files.clip
      .split(/[\\/]/)
      .pop()!
      .replace(/\.glb$/, '');
    const state = animator.states.find((candidate) => candidate.clip === clipName);
    for (const prop of state?.props ?? []) {
      if (prop.clip === null) continue;
      const { attached } = attachGLTFClips(
        this.model,
        await io.read(resolve(files.clip, `../${prop.clip}.glb`)),
      );
      this.props.set(prop.mount, { clip: attached[0], loop: prop.loop, speed: prop.speed });
    }
  }

  // Model-space world matrices of every node at `time`
  pose(time: number): Float32Array {
    const nodes = this.model.nodes!;
    const translations = new Float32Array(nodes.length * 3);
    const rotations = new Float32Array(nodes.length * 4);
    const scales = new Float32Array(nodes.length * 3);
    nodes.forEach((node, i) => {
      translations.set(node.translation, i * 3);
      rotations.set(node.rotation, i * 4);
      scales.set(node.scale, i * 3);
    });
    const layers = [
      { clip: this.clip, time },
      ...[...this.props.values()].map(({ clip, loop, speed }) => ({
        clip,
        time: clipTimeAt(clip, time * speed, loop),
      })),
    ];
    for (const { clip, time: at } of layers) {
      for (const channel of clip.channels) {
        const sampler = clip.samplers[channel.sampler];
        if (channel.path === 'translation') {
          sampleAnimationSampler(sampler, at, 3, false, translations, channel.node * 3);
        } else if (channel.path === 'rotation') {
          sampleAnimationSampler(sampler, at, 4, true, rotations, channel.node * 4);
        } else if (channel.path === 'scale') {
          sampleAnimationSampler(sampler, at, 3, false, scales, channel.node * 3);
        }
      }
    }
    if (this.clip.humanoid) {
      poseHumanoidClip(this.binding, this.clip.humanoid, time, translations, rotations);
    }

    const worlds = new Float32Array(nodes.length * 16);
    const local = mat4.create();
    const stack: [number, number][] = this.model.roots!.map((node) => [node, -1]);
    while (stack.length > 0) {
      const [index, parent] = stack.pop()!;
      mat4.fromRotationTranslationScale(
        local,
        rotations.subarray(index * 4, index * 4 + 4) as unknown as quat,
        translations.subarray(index * 3, index * 3 + 3) as unknown as vec3,
        scales.subarray(index * 3, index * 3 + 3) as unknown as vec3,
      );
      const world = worlds.subarray(index * 16, index * 16 + 16) as unknown as mat4;
      if (parent < 0) mat4.copy(world, local);
      else
        mat4.multiply(
          world,
          worlds.subarray(parent * 16, parent * 16 + 16) as unknown as mat4,
          local,
        );
      for (const child of nodes[index].children) stack.push([child, index]);
    }
    return worlds;
  }

  nodeNamed(name: string): number {
    return this.model.nodes!.findIndex((node) => node.name === name);
  }
}

const matrixOf = (worlds: Float32Array, node: number) =>
  worlds.subarray(node * 16, node * 16 + 16) as unknown as mat4;
const position = (worlds: Float32Array, node: number) =>
  mat4.getTranslation(vec3.create(), matrixOf(worlds, node));
const scaleOf = (worlds: Float32Array, node: number) =>
  mat4.getScaling(vec3.create(), matrixOf(worlds, node))[0];

// A rigid mesh's long axis and centre in world space, given its node's world matrix: the
// longest side of its bounding box in the node's frame
function longAxis(doc: Document, meshNodeName: string, world: mat4) {
  const node = doc
    .getRoot()
    .listNodes()
    .find((candidate) => candidate.getName() === meshNodeName)!;
  const positions = node.getMesh()!.listPrimitives()[0].getAttribute('POSITION')!;
  const min = positions.getMin([]);
  const max = positions.getMax([]);
  const extent = [0, 1, 2].map((axis) => max[axis] - min[axis]);
  const axis = extent.indexOf(Math.max(...extent));
  const direction = vec3.fromValues(world[axis * 4], world[axis * 4 + 1], world[axis * 4 + 2]);
  const centre = vec3.transformMat4(
    vec3.create(),
    [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
    world,
  );
  return { direction: vec3.normalize(direction, direction), centre };
}

const laevat = characterFiles('laevat', 'A_actor_laevat_ui_relax_sp_01');

describe.skipIf(!present(laevat))('laevat mounts', () => {
  const character = new PosedCharacter();
  beforeAll(() => character.load(laevat));

  it('lists the sword slot on wep_R and the ice cream played in relax_sp_01', () => {
    const { weapon, mounts } = character.layout;
    expect(weapon?.type).toBe('sword');
    expect(weapon?.sockets.map((socket) => socket.path.split('/').pop())).toEqual(['wep_R']);
    expect(character.paths.has(weapon!.sockets[0].path)).toBe(true);
    const prop = mounts.find((mount) => mount.name === 'chr_0016_laevat_deco_1')!;
    expect(character.props.has(prop.name)).toBe(true);
    expect(character.paths.has(`${prop.path}/Root/bingqilin_move_jnt`)).toBe(true);
  });

  // The prop's pivot sits in her fingers, a hand's length from the wrist joint: while it is out
  // that offset must hold steady through the whole performance (13 cm, within a few mm), which
  // only a prop placed in the right frame and timed with the body does.
  it('holds the ice cream in a hand while it is out, and shrinks it to nothing otherwise', () => {
    const iceCream = character.nodeNamed('bingqilin_move_jnt');
    const hand = character.nodeNamed('Bip001_R_Hand');
    const distances: number[] = [];
    for (let time = 0; time < character.clip.duration; time += 0.5) {
      const worlds = character.pose(time);
      if (scaleOf(worlds, iceCream) < 0.5) continue;
      distances.push(vec3.distance(position(worlds, iceCream), position(worlds, hand)));
    }
    expect(distances.length).toBeGreaterThan(10);
    expect(Math.max(...distances)).toBeLessThan(0.15);
    expect(Math.max(...distances) - Math.min(...distances)).toBeLessThan(0.03);
    expect(scaleOf(character.pose(0), iceCream)).toBeLessThan(1e-3);
  });
});

const chen = characterFiles('chen', 'A_actor_chen_ui_overview_loop');
const chenSword = resolve(root, '_weapons/wpn_sword_0003/wpn_sword_0003.glb');

// Chen's overview pose holds the sword sheathed at her side: the library sword on her wep_R
// socket must lie along both parts of the scabbard she carries (decos 1 and 2)
describe.skipIf(!present({ ...chen, chenSword }))('chen sword', () => {
  const character = new PosedCharacter();
  let sword: Document;
  beforeAll(async () => {
    await character.load(chen);
    sword = await (await withGLTFCodecs(new NodeIO())).read(chenSword);
  });

  it('sits in the scabbard', () => {
    const worlds = character.pose(0);
    const { sockets } = character.layout.weapon!;
    const socketNode = character.paths.get(sockets[0].path)!;
    const swordMesh = sword
      .getRoot()
      .listNodes()
      .find((node) => node.getName() === 'S_wpn_sword_0003_01_lod0')!;
    const swordWorld = mat4.multiply(
      mat4.create(),
      matrixOf(worlds, socketNode),
      sockets[0].socket as unknown as mat4,
    );
    mat4.multiply(swordWorld, swordWorld, swordMesh.getWorldMatrix() as unknown as mat4);
    const blade = longAxis(sword, 'S_wpn_sword_0003_01_lod0', swordWorld);
    for (const scabbard of ['S_wpn_misc_0002_01_lod0', 'S_wpn_misc_0003_01_lod0']) {
      const part = longAxis(
        character.doc,
        scabbard,
        matrixOf(worlds, character.nodeNamed(scabbard)),
      );
      expect(Math.abs(vec3.dot(blade.direction, part.direction))).toBeGreaterThan(0.99);
      // On the blade's line, not beside it: the scabbard's two parts sit at different points
      // along the blade, so their centres are compared to its axis, not to its centre
      const offset = vec3.subtract(vec3.create(), part.centre, blade.centre);
      const along = vec3.scale(vec3.create(), blade.direction, vec3.dot(offset, blade.direction));
      expect(vec3.length(vec3.subtract(offset, offset, along))).toBeLessThan(0.03);
    }
  });
});
