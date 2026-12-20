import type { SequenceRun } from '@animation/sequence/evaluate';
import type { SequenceItem } from '@animation/sequence/types';
import type { CutsceneSources } from '@animation/cutscene/sources';
import type { Cutscene, CutsceneActor, CutsceneLight } from '@animation/cutscene/types';
import { Component } from '../../core/ecs/Component';

/** What plays a cutscene's sounds, and tells its time by them while they play. */
export interface CutsceneSoundtrack {
  /**
   * Plays from `from`; called again after a seek, a resume or a change of speed. Where the
   * timeline goes round its loop the soundtrack does so by itself, its time running on
   * (`itemsGoingRound`).
   */
  play(cutscene: Cutscene, from: number, speed: number, goesRound: boolean): void;
  stop(): void;
  /** The time being heard, as `from` counts it; undefined, the cutscene runs on the frame's time. */
  now(): number | undefined;
}

/** An actor as it plays: its entity, and the timeline of its tracks. */
export interface CutscenePlayer {
  actor: CutsceneActor;
  entity: string;
  run: SequenceRun;
  // The round its voices were last laid out for (CutsceneComponent.rounds)
  rounds?: number;
}

/** A light of its own as it plays: the entity that shines. */
export interface CutsceneLamp {
  light: CutsceneLight;
  entity: string;
}

export interface CutsceneComponentProps {
  cutscene: Cutscene;
  sources: CutsceneSources;
  players?: CutscenePlayer[];
  lamps?: CutsceneLamp[];
  unitsPerMetre?: number;
  soundtrack?: CutsceneSoundtrack;
  playing?: boolean;
  speed?: number;
  hold?: boolean;
  onHold?: () => void;
  onShot?: (shot: SequenceItem) => void;
  onTime?: (time: number) => void;
  handBack?: (() => void)[];
}

/**
 * A cutscene playing (laid by `playCutscene`, taken away by `endCutscene`): its one clock, which
 * every track is read at. CutsceneSystem moves it on and the actors' timelines follow it;
 * SequenceCameraSystem shows its shots.
 */
export class CutsceneComponent extends Component {
  static componentName = 'Cutscene';

  cutscene!: Cutscene;
  sources!: CutsceneSources;
  players: CutscenePlayer[] = [];
  lamps: CutsceneLamp[] = [];
  // World units per metre of the cutscene
  unitsPerMetre = 1;
  soundtrack: CutsceneSoundtrack | undefined = undefined;
  // Seconds; set by `seek`
  time = 0;
  // How often the time has gone back to the loop's start since it last got there by itself
  rounds = 0;
  playing = true;
  speed = 1;
  // Stays on its last frame at the end, paused, rather than ending
  hold = false;
  onHold: (() => void) | undefined = undefined;
  onShot: ((shot: SequenceItem) => void) | undefined = undefined;
  onTime: ((time: number) => void) | undefined = undefined;
  // The shot last told of
  shot: SequenceItem | undefined = undefined;
  // The time was set rather than run to: nothing that happens in between happens
  jumped = true;
  // The speed the soundtrack was last told to play at; 0, stopped
  heardAt = 0;
  // The shots by start
  shots: SequenceItem[] = [];
  // Puts back what the cutscene took over, last taken first
  handBack: (() => void)[] = [];

  constructor(props: CutsceneComponentProps) {
    super(CutsceneComponent.componentName);
    this.assign(props);
  }

  seek(time: number): void {
    this.time = Math.min(Math.max(time, 0), this.cutscene.duration);
    this.rounds = 0;
    this.jumped = true;
  }

  recreate(props: CutsceneComponentProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.time = 0;
    this.rounds = 0;
    this.jumped = true;
    this.heardAt = 0;
  }

  private assign(props: CutsceneComponentProps): void {
    this.cutscene = props.cutscene;
    this.sources = props.sources;
    this.players = props.players ?? [];
    this.lamps = props.lamps ?? [];
    this.unitsPerMetre = props.unitsPerMetre ?? 1;
    this.soundtrack = props.soundtrack;
    this.playing = props.playing ?? true;
    this.speed = props.speed ?? 1;
    this.hold = props.hold ?? false;
    this.onHold = props.onHold;
    this.onShot = props.onShot;
    this.onTime = props.onTime;
    this.shot = undefined;
    this.handBack = props.handBack ?? [];
    this.shots = [...props.cutscene.shots].sort((a, b) => a.start - b.start);
  }
}
