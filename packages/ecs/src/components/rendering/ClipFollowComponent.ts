import type { AnimGraphInstance } from '@animation/graph/program';
import { Component } from '../../core/ecs/Component';

/** A stretch of a clip on a track. */
export interface FollowSegment {
  // Absent: the bind pose
  clip?: string;
  // Seconds into the track
  start: number;
  // The part of the clip played, in its seconds, how fast and how many times over
  clipStart: number;
  clipEnd: number;
  rate: number;
  loops: number;
}

/** What the entity plays while its driver plays a certain clip. */
export interface FollowTrack {
  segments: readonly FollowSegment[];
  // Seconds into the driver's clip the track starts at, again on each of the clip's loops.
  // Absent: it starts with the clip and runs on over its loops, on a length of its own
  from?: number;
}

export interface ClipFollowComponentProps {
  // Id of the entity whose playing clip decides
  driver: string;
  // What it plays while the driver's clip has no track, on its own clock; absent: the bind pose
  rest?: AnimGraphInstance;
  // What it plays with the driver's clips, by clip
  tracks?: ReadonlyMap<string, FollowTrack>;
}

/**
 * A posed entity that plays what goes with another entity's clip: a prop animated along with the
 * move that uses it, a weapon that opens for an attack. ClipFollowSystem puts the graph on the
 * entity's AnimGraphComponent.
 */
export class ClipFollowComponent extends Component {
  static componentName = 'ClipFollow';

  driver = '';
  rest: AnimGraphInstance | undefined;
  tracks: ReadonlyMap<string, FollowTrack> = new Map();
  // Bool parameters of `rest`, each true while the driver plays one of its clips
  flags: readonly { param: string; clips: ReadonlySet<string> }[] = [];
  // The graphs playing the tracks' clips, by clip (ClipFollowSystem)
  readonly playing = new Map<string, AnimGraphInstance>();

  constructor(props: ClipFollowComponentProps) {
    super(ClipFollowComponent.componentName);
    this.driver = props.driver;
    this.rest = props.rest;
    this.tracks = props.tracks ?? new Map();
  }

  recreate(props: ClipFollowComponentProps): void {
    this.reset();
    this.driver = props.driver;
    this.rest = props.rest;
    this.tracks = props.tracks ?? new Map();
  }

  reset(): void {
    super.reset();
    this.driver = '';
    this.rest = undefined;
    this.tracks = new Map();
    this.flags = [];
    this.playing.clear();
  }
}
