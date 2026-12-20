import type { SoundBank } from '../../audio/SoundBank';
import type { SoundEmitter, SoundPosting } from '../../audio/SoundPlayer';
import type { SoundKind } from '../../audio/volumes';
import { Component } from '../../core/ecs/Component';

/** The stretch a sound goes with, and what becomes of it as that ends. */
export interface SoundHold {
  // The second the stretch ends at: of a cast (the host's SkillCastComponent.cast), which must also
  // still be on, or, without one, of the sound itself
  end: number;
  cast?: { host: string; number: number };
  // Ended within this many seconds of its start, the sound is cut short over the fade
  interrupt: number;
  interruptFade: number;
  // Ended later, it stops over this many seconds; null: it rings out
  stopFade: number | null;
}

export interface SoundRequest {
  bank: SoundBank;
  event: string;
  kind: SoundKind;
  // Seconds ago it was due
  late: number;
  hold?: SoundHold;
}

/** A request once it is made: what it plays, if it plays anything, for whoever waits on it. */
export interface RequestedSound extends SoundRequest {
  posted: boolean;
  // Seconds since
  age: number;
  posting: SoundPosting | undefined;
}

export interface SoundEmitterProps {
  // It goes from the world once it has nothing more to sound
  once?: boolean;
}

/**
 * What sounds where the entity is (its root): the events asked of it, which SoundSystem posts, and
 * those that go with a cast. Put on an entity as it is first asked to sound (`requestSound`).
 */
export class SoundEmitterComponent extends Component {
  static componentName = 'SoundEmitter';

  once = false;
  readonly requests: RequestedSound[] = [];
  emitter: SoundEmitter | undefined = undefined;

  constructor(props: SoundEmitterProps = {}) {
    super(SoundEmitterComponent.componentName);
    this.once = props.once ?? false;
  }

  request(request: SoundRequest): RequestedSound {
    const requested = { ...request, posted: false, age: 0, posting: undefined };
    this.requests.push(requested);
    return requested;
  }

  recreate(props: SoundEmitterProps = {}): void {
    this.reset();
    this.once = props.once ?? false;
  }

  onDetach(): void {
    // What was to stop with a cast stops with the entity, too
    for (const { hold, posting } of this.requests) {
      if (hold && hold.stopFade !== null) posting?.stop(hold.stopFade);
    }
    this.emitter?.release(0);
    this.emitter = undefined;
    super.onDetach();
  }

  reset(): void {
    super.reset();
    this.once = false;
    this.requests.length = 0;
    this.emitter = undefined;
  }
}
