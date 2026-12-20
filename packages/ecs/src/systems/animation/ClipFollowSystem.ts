import { clipSourceOf } from '@animation/graph/clipSource';
import { AnimGraphInstance, type AnimPlayback, compileAnimGraph } from '@animation/graph/program';
import { singleClipGraph } from '@animation/graph/singleClip';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import {
  ClipFollowComponent,
  type FollowSegment,
  type FollowTrack,
} from '../../components/rendering/ClipFollowComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';
import { playGraph } from '../../entities/clipPlayback';
import { resolveGLTFModel } from './skeletonModel';

/**
 * Plays on every ClipFollowComponent's entity what goes with its driver's clip. It runs before the
 * graphs advance and sets the follower to where the driver stands, so both then move by the same
 * step and show the same moment, whatever was sought, replaced or paused.
 */
export class ClipFollowSystem extends System {
  constructor() {
    super('ClipFollowSystem', SystemPriorities.CLIP_FOLLOW, 'render');
  }

  update(): void {
    for (const entity of this.world.getEntitiesWithComponents([
      ClipFollowComponent,
      AnimGraphComponent,
    ])) {
      const follow = entity.getComponent<ClipFollowComponent>(ClipFollowComponent.componentName);
      const graph = entity.getComponent<AnimGraphComponent>(AnimGraphComponent.componentName);
      const driver = this.world.getEntityById(follow.driver);
      const driving = driver?.tryGetComponent(AnimGraphComponent);
      const model = driver && resolveGLTFModel(driver);
      const played = model ? driving?.posing?.current(clipSourceOf(model)) : undefined;
      graph.playing = driving?.playing ?? true;
      graph.speed = driving?.speed ?? 1;

      for (const { param, clips } of follow.flags) {
        follow.rest?.set(param, !!played && !playedOut(played) && clips.has(played.clip.name));
      }
      const track = played && follow.tracks.get(played.clip.name);
      if (!track) {
        if (graph.graph !== follow.rest) playGraph(entity, follow.rest);
        continue;
      }
      const at = segmentAt(track.segments, trackTime(track, played));
      const next = at?.clip === undefined ? undefined : instanceOf(follow, at.clip);
      if (graph.graph !== next) playGraph(entity, next);
      if (!at || !next) continue;
      next.seek(at.time);
      graph.speed *= played.speed * at.rate;
    }
  }
}

function playedOut({ clip, loop, elapsed, speed }: AnimPlayback): boolean {
  return !loop && elapsed * speed >= clip.duration;
}

function trackTime(track: FollowTrack, { clip, loop, elapsed, speed, time }: AnimPlayback): number {
  if (track.from !== undefined) return Math.max(time - track.from, 0);
  // A clip held on its last frame holds what goes with it
  return loop ? elapsed * speed : Math.min(elapsed * speed, clip.duration);
}

/** Where a track stands `time` seconds in, played over and over. */
export function segmentAt(
  segments: readonly FollowSegment[],
  time: number,
): { clip: string | undefined; time: number; rate: number } | undefined {
  const last = segments.at(-1);
  if (!last) return undefined;
  const length = last.start + ((last.clipEnd - last.clipStart) / last.rate) * last.loops;
  const at = length > 0 ? time % length : 0;
  const segment = segments.filter(({ start }) => start <= at).at(-1) ?? segments[0];
  const { clip, clipStart, clipEnd, rate } = segment;
  const span = clipEnd - clipStart;
  const into = Math.max(at - segment.start, 0) * rate;
  return { clip, rate, time: clipStart + (span > 0 ? into % span : 0) };
}

function instanceOf(follow: ClipFollowComponent, clip: string): AnimGraphInstance {
  let instance = follow.playing.get(clip);
  if (!instance) {
    instance = new AnimGraphInstance(compileAnimGraph(singleClipGraph(clip, { loop: false })));
    follow.playing.set(clip, instance);
  }
  return instance;
}
