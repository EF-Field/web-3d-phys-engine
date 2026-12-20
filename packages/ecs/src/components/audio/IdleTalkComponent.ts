import type { vec3 } from 'gl-matrix';
import { Component } from '../../core/ecs/Component';
import type { ClipPick } from '../rendering/AnimGraphComponent';

/** A written talk: who says which event of their own bank, in turn. */
export interface IdleTalk {
  // Seconds until it may be had again
  cooldown: number;
  lines: readonly { speaker: string; event: string }[];
}

export interface IdleTalkProps {
  // Who it is in the talks
  name: string;
  // The speaker's trigger for what it says to itself
  trigger: string;
  // Seconds of nothing asked of anyone until it speaks up
  after: number;
  // Seconds between the end of one and the next, whoever speaks
  pause: number;
  // How likely it speaks alone, against having a talk where those of one are there
  chances: { alone: number; talk: number };
  // Those it opens
  talks: readonly IdleTalk[];
}

/** An entity with a voice that says something when nothing has been asked of it for a while. */
export class IdleTalkComponent extends Component {
  static componentName = 'IdleTalk';

  talk!: IdleTalkProps;
  // Where it last was and what it played, for telling that something was asked of it
  stood: vec3 | undefined = undefined;
  pick: ClipPick | undefined = undefined;

  constructor(props: IdleTalkProps) {
    super(IdleTalkComponent.componentName);
    this.talk = props;
  }

  recreate(props: IdleTalkProps): void {
    this.reset();
    this.talk = props;
  }

  reset(): void {
    super.reset();
    this.stood = undefined;
    this.pick = undefined;
  }
}
