import { mat4, quat, vec3 } from 'gl-matrix';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bindPoseOf, sampleClipPose } from '@animation/clip/pose';
import { sampleAnimationSampler } from '@animation/clip/sampler';
import type { AnimationClip } from '@animation/clip/types';
import { bakeMmdClip, MMD_REFERENCE_ARM_ANGLE, MmdRetarget } from '@animation/mmd/retarget';
import { readVmd } from '@animation/mmd/vmd';
import type { AnimatedModel, RigNode } from '@animation/rig';
import { hgrpMmdTarget } from '../readers/mmdTarget';

// Machine-local data (gitignored): a converted character and user-supplied motions
const ASSETS = resolve(import.meta.dirname, '../../../web-client/assets');
const GLB = resolve(ASSETS, 'hgrp/aglina/aglina.glb');
const VMD = resolve(ASSETS, 'pmx_jsspsi/model_action.vmd');
const DANCE = resolve(ASSETS, 'pmx_jsspsi/vmd_motion/千束.vmd');
const present = existsSync(GLB) && existsSync(VMD);

// The node hierarchy straight from the glb's JSON chunk: all the retarget reads
function readRig(file: string): AnimatedModel {
  const glb = readFileSync(file);
  const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
  const nodes: RigNode[] = json.nodes.map((node: Record<string, number[] | string>) => ({
    name: node.name,
    translation: node.translation ?? [0, 0, 0],
    rotation: node.rotation ?? [0, 0, 0, 1],
    scale: node.scale ?? [1, 1, 1],
    children: node.children ?? [],
  }));
  return { nodes, roots: json.scenes[json.scene ?? 0].nodes, meshes: [], instances: [] };
}

function worlds(model: AnimatedModel, pose = bindPoseOf(model)): Float32Array {
  const nodes = model.nodes!;
  const out = new Float32Array(nodes.length * 16);
  const visit = (i: number, parent?: Float32Array) => {
    const local = mat4.fromRotationTranslationScale(
      mat4.create(),
      pose.rotations.subarray(i * 4, i * 4 + 4),
      pose.translations.subarray(i * 3, i * 3 + 3),
      pose.scales.subarray(i * 3, i * 3 + 3),
    );
    const world = out.subarray(i * 16, i * 16 + 16);
    if (parent) mat4.multiply(world, parent, local);
    else mat4.copy(world, local);
    nodes[i].children.forEach((child) => visit(child, world));
  };
  model.roots!.forEach((root) => visit(root));
  return out;
}

// The posed worlds carried by the clip's frame at `time`: where the character's entity puts them
function carry(w: Float32Array, clip: AnimationClip, time: number): Float32Array {
  const t = new Float32Array(3);
  const r = new Float32Array(4);
  sampleAnimationSampler(clip.frame!.translation, time, 3, false, t, 0);
  sampleAnimationSampler(clip.frame!.rotation, time, 4, true, r, 0);
  const frame = mat4.fromRotationTranslation(mat4.create(), r, t);
  for (let i = 0; i < w.length; i += 16) {
    const m = w.subarray(i, i + 16);
    mat4.multiply(m, frame, m);
  }
  return w;
}

const at = (w: Float32Array, i: number) =>
  vec3.fromValues(w[i * 16 + 12], w[i * 16 + 13], w[i * 16 + 14]);

describe.skipIf(!present)('MMD motion on a character', () => {
  const model = present ? readRig(GLB) : ({} as AnimatedModel);
  const target = present ? hgrpMmdTarget(model)! : undefined;
  const node = (name: string) => model.nodes!.findIndex((n) => n.name === name);

  it('maps the skeleton, which faces +z with its left at +x as the mirrored MMD axes need', () => {
    expect(target).toBeDefined();
    const rest = worlds(model);
    const foot = at(rest, node('Bip001_L_Foot'));
    expect(at(rest, node('Bip001_L_Toe0Nub'))[2]).toBeGreaterThan(foot[2]);
    expect(foot[0]).toBeGreaterThan(0);
  });

  it('bakes a pose: each arm and leg segment points where the motion turns the reference rest', async () => {
    const motion = await readVmd(new Uint8Array(readFileSync(VMD)).buffer);
    const clip = bakeMmdClip(target!, motion, { name: 'pose' });
    const bind = bindPoseOf(model);
    const pose = {
      translations: Float32Array.from(bind.translations),
      rotations: Float32Array.from(bind.rotations),
      scales: Float32Array.from(bind.scales),
    };
    sampleClipPose(model, clip, 0, pose);
    const rest = worlds(model);
    const posed = carry(worlds(model, pose), clip, 0);
    const retarget = new MmdRetarget(target!);
    retarget.evaluator.evaluate(motion, 0);
    const proxy = retarget.proxy;
    const world = (name: string) => {
      const i = proxy.index.get(name)!;
      return quat.clone(retarget.evaluator.worldRotations.subarray(i * 4, i * 4 + 4));
    };
    const direction = (w: Float32Array, from: string, to: string) => {
      const d = vec3.subtract(vec3.create(), at(w, node(to)), at(w, node(from)));
      return vec3.normalize(d, d);
    };
    // Expected: the rest direction (the arm lowered to the reference angle) turned by the MMD
    // bone's world rotation, carried between the mirrored axes
    const expected = (bone: string, d: vec3, referenceArm: boolean) => {
      const r = vec3.clone(d);
      if (referenceArm) {
        const h = Math.hypot(r[0], r[2]);
        vec3.set(
          r,
          (r[0] / h) * Math.cos(MMD_REFERENCE_ARM_ANGLE),
          -Math.sin(MMD_REFERENCE_ARM_ANGLE),
          (r[2] / h) * Math.cos(MMD_REFERENCE_ARM_ANGLE),
        );
      }
      r[2] = -r[2];
      vec3.transformQuat(r, r, world(bone));
      r[2] = -r[2];
      return r;
    };
    for (const [s, side] of [
      ['左', 'L'],
      ['右', 'R'],
    ] as const) {
      const upperRest = direction(rest, `Bip001_${side}_UpperArm`, `Bip001_${side}_Forearm`);
      const upper = direction(posed, `Bip001_${side}_UpperArm`, `Bip001_${side}_Forearm`);
      expect(vec3.distance(upper, expected(`${s}腕`, upperRest, true))).toBeLessThan(1e-3);
      const thighRest = direction(rest, `Bip001_${side}_Thigh`, `Bip001_${side}_Calf`);
      const thigh = direction(posed, `Bip001_${side}_Thigh`, `Bip001_${side}_Calf`);
      expect(vec3.distance(thigh, expected(`${s}足D`, thighRest, false))).toBeLessThan(1e-3);
    }
    for (const value of pose.rotations) expect(Number.isFinite(value)).toBe(true);
  });

  it('carries the travel in the frame: the frame and the skeleton in it put the root where the motion does', async () => {
    const motion = await readVmd(
      new Uint8Array(readFileSync(existsSync(DANCE) ? DANCE : VMD)).buffer,
    );
    const clip = bakeMmdClip(target!, motion, { name: 'travel' });
    if (existsSync(DANCE)) {
      const travel = clip.frame!.translation.output;
      expect(Math.max(...travel.map(Math.abs))).toBeGreaterThan(0.1);
    }
    const retarget = new MmdRetarget(target!);
    const root = target!.bones.get(target!.rootBone)!;
    const proxyRoot = retarget.proxy.index.get(target!.rootBone)!;
    const bind = bindPoseOf(model);
    for (const time of [0, clip.duration / 2, clip.duration]) {
      const pose = {
        translations: Float32Array.from(bind.translations),
        rotations: Float32Array.from(bind.rotations),
        scales: Float32Array.from(bind.scales),
      };
      sampleClipPose(model, clip, time, pose);
      const posed = carry(worlds(model, pose), clip, time);
      retarget.evaluator.evaluate(motion, Math.min(time * 30, motion.frameCount));
      const p = retarget.evaluator.worldPositions;
      const expected = vec3.fromValues(
        p[proxyRoot * 3],
        p[proxyRoot * 3 + 1],
        -p[proxyRoot * 3 + 2],
      );
      expect(vec3.distance(at(posed, root), expected)).toBeLessThan(1e-3);
    }
  });

  it('spreads a limb segment roll over its twist links: 1/3 and 2/3 of the way', async () => {
    const motion = await readVmd(
      new Uint8Array(readFileSync(existsSync(DANCE) ? DANCE : VMD)).buffer,
    );
    const clip = bakeMmdClip(target!, motion, { name: 'twist' });
    const bind = bindPoseOf(model);
    const rest = worlds(model);
    const rotationOf = (w: Float32Array, i: number) => {
      const q = mat4.getRotation(quat.create(), w.subarray(i * 16, i * 16 + 16));
      return quat.normalize(q, q);
    };
    // The roll of `b` against `a` since rest, about the segment `a` → `to`
    const roll = (w: Float32Array, a: number, b: number, to: number) => {
      const change = quat.multiply(
        quat.create(),
        quat.invert(quat.create(), rotationOf(w, a)),
        rotationOf(w, b),
      );
      const restChange = quat.multiply(
        quat.create(),
        quat.invert(quat.create(), rotationOf(rest, a)),
        rotationOf(rest, b),
      );
      quat.multiply(change, change, quat.invert(restChange, restChange));
      if (change[3] < 0) quat.scale(change, change, -1);
      const axis = vec3.normalize(vec3.create(), model.nodes![to].translation as vec3);
      return (
        2 * Math.atan2(vec3.dot(vec3.fromValues(change[0], change[1], change[2]), axis), change[3])
      );
    };
    let largest = 0;
    for (let k = 0; k <= 30; k++) {
      const time = (clip.duration * k) / 30;
      const pose = {
        translations: Float32Array.from(bind.translations),
        rotations: Float32Array.from(bind.rotations),
        scales: Float32Array.from(bind.scales),
      };
      sampleClipPose(model, clip, time, pose);
      const posed = worlds(model, pose);
      for (const [from, to, links] of [
        ['Bip001_L_Forearm', 'Bip001_L_Hand', ['Bip001_L_ForeTwist', 'Bip001_L_ForeTwist1']],
        ['Bip001_R_UpperArm', 'Bip001_R_Forearm', ['Bip001_RUpArmTwist', 'Bip001_RUpArmTwist1']],
      ] as const) {
        const whole = roll(posed, node(from), node(to), node(to));
        largest = Math.max(largest, Math.abs(whole));
        links.forEach((link, i) =>
          expect(roll(posed, node(from), node(link), node(to))).toBeCloseTo(
            (whole * (i + 1)) / 3,
            3,
          ),
        );
      }
    }
    expect(largest).toBeGreaterThan(0.05);
  });
});
