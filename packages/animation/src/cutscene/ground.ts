import { mat4, quat, vec3 } from 'gl-matrix';
import { ClipPoseSampler } from '../clip/pose';
import { sampleClipStance } from '../locomotion/rootMotion';
import { type AnimatedModel, posingModelOf, restWorldMatrices } from '../rig';
import { itemTimeAt } from '../sequence/evaluate';
import { runningItem, type SequenceItem } from '../sequence/types';
import { seenAt } from './evaluate';
import type { CutsceneSources } from './sources';
import type { Cutscene } from './types';

/** An actor who can stand: the model, its clips attached, and the nodes of its feet. */
export interface StandingActor {
  model: AnimatedModel;
  feet: readonly number[];
}

// Seconds between the looks at who stands where: a step takes longer
const LOOK_STEP = 0.1;
// Metres a second: a foot slower than this bears, a faster one is on its way
const BEARING_SPEED = 0.3;

const at = { translation: vec3.create(), rotation: quat.create() };
const stance = mat4.create();
const node = mat4.create();
const foot = vec3.create();

/**
 * The height of the ground in each shot, in the cutscene's frame: that under the lowest foot
 * somebody seen in it stands on. A level's ground is uneven and a stage's is flat: one height a
 * shot moves only where the picture cuts. A shot in which nobody stands has the ground of the next
 * one in which somebody does — whoever falls, falls towards it — or else of the last; empty when
 * nobody ever does. An actor whose clips do not say where it stands (`chained`) does not count.
 */
export function shotGrounds(
  cutscene: Cutscene,
  sources: Pick<CutsceneSources, 'clip'>,
  actors: ReadonlyMap<string, StandingActor>,
): Map<SequenceItem, number> {
  const sampler = new ClipPoseSampler();
  const figures = cutscene.actors.flatMap((actor) => {
    const standing = actors.get(actor.id);
    if (!standing || actor.placement !== 'staged' || actor.carriedBy) return [];
    const model = posingModelOf(standing.model);
    const rest = restWorldMatrices(model);
    const clips = new Map(
      actor.body.map(({ source }) => {
        const name = sources.clip(actor.id, source);
        return [source, model.animations?.find((clip) => clip.name === name)];
      }),
    );
    // How high each foot's node is over the ground it stands on
    const feet = standing.feet.map((index) => ({ index, sole: rest[index * 16 + 13] }));
    return [{ actor, model, feet, clips, scale: model.humanoid?.rig.scale ?? 1 }];
  });

  const standingIn = (shot: SequenceItem): number | undefined => {
    let ground: number | undefined;
    const end = Math.min(shot.start + shot.out - shot.in, cutscene.duration);
    for (const { actor, model, feet, clips, scale } of figures) {
      const before = feet.map(() => vec3.create());
      let running: SequenceItem | undefined;
      for (let t = shot.start; t < end; t += LOOK_STEP) {
        const item = seenAt(actor.visible, t) ? runningItem(actor.body, t) : undefined;
        const clip = item && clips.get(item.source);
        const followed = clip !== undefined && item === running;
        running = clip && item;
        if (!clip) continue;
        const time = itemTimeAt(item, t);
        sampleClipStance(clip, time, scale, at);
        mat4.fromRotationTranslation(stance, at.rotation, at.translation);
        feet.forEach(({ index, sole }, k) => {
          sampler.nodeMatrix(model, clip, time, index, node);
          mat4.getTranslation(foot, mat4.multiply(node, stance, node));
          const bears = followed && vec3.distance(before[k], foot) < BEARING_SPEED * LOOK_STEP;
          vec3.copy(before[k], foot);
          const under = actor.place.position[1] + foot[1] - sole;
          if (bears && (ground === undefined || under < ground)) ground = under;
        });
      }
    }
    return ground;
  };

  const shots = [...cutscene.shots].sort((a, b) => a.start - b.start);
  const measured = shots.map(standingIn);
  const grounds = new Map<SequenceItem, number>();
  shots.forEach((shot, k) => {
    const ground = measured.slice(k).find((y) => y !== undefined) ?? [...grounds.values()].pop();
    if (ground !== undefined) grounds.set(shot, ground);
  });
  return grounds;
}
