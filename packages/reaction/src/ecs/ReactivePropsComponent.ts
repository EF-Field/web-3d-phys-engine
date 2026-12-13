import { Component } from '@ecs/core/ecs/Component';
import type { Rgb } from '../render/glow';
import type { PropMatter, PropStore } from '../world/props';

export interface ReactivePropsProps {
  // By the field's kinds; a kind without takes no part in the reactions
  matter: (PropMatter | undefined)[];
}

/**
 * Says what a field of loose props (RigidPropsComponent, on the same entity) is made of. A prop
 * is no carrier until heat reaches it: then it reacts as a carrier of its own (`carriers`,
 * world/props.ts) until it has cooled; what it holds is then kept, as it is, for when heat
 * reaches it again. A prop that burnt away is taken out of the world.
 */
export class ReactivePropsComponent extends Component {
  static componentName = 'ReactiveProps';
  // One of a scene and holding its whole state: a removed one is not kept for another scene
  static poolConfig = { initialSize: 0, maxSize: 0 };

  matter: (PropMatter | undefined)[];
  // The reacting props as carriers, of the scene's reactions: what they hold and how they react
  carriers: PropStore | undefined = undefined;
  // The props that react, each with `carriers.applied` when it began: rows reported before
  // then say nothing of it
  reacting = new Map<number, number>();
  // The props that react no more, with what they held
  parked = new Set<number>();
  // By kind, once it was asked for: its colour before anything burnt
  fresh: (Rgb | undefined)[] = [];

  constructor(props: ReactivePropsProps) {
    super(ReactivePropsComponent.componentName);
    this.matter = props.matter;
  }

  reset(): void {
    super.reset();
    this.matter = [];
    this.carriers = undefined;
    this.reacting.clear();
    this.parked.clear();
    this.fresh = [];
  }
}
