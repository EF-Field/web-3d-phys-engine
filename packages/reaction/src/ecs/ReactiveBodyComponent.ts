import { Component } from '@ecs/core/ecs/Component';
import type { Body } from '../core/body';
import type { Extent, Vec3 } from '../core/geometry';
import { wholeExtent, wholeMass } from '../core/layers';
import type { Burn, Burning, Source } from '../core/step';

export interface ReactiveBodyProps {
  body: Body;
}

/** An entity that carries conserved quantities, and what feeds or drains it from outside. */
export class ReactiveBodyComponent extends Component {
  static componentName = 'ReactiveBody';

  // The body and, where it is thick, the layers under it: outermost first. The world touches
  // the outermost; the rest only pass heat and make up what it loses
  layers: Body[];
  // W/(m²·K) at the surface the layers were cut for
  layerExchange = 0;
  sources: Source[] = [];
  // What the heat laid in the scene where it lies gives it now (HeatFieldSystem), set anew
  // every update
  laid: Source[] = [];
  // Where it rests, in meters: the middle of its underside. What it touches and whose flame
  // reaches it follow from this and its size
  base: Vec3 = [0, 0, 0];
  // m: the room it takes over `base` where it is loose pieces lying apart and no one solid, a
  // heap; its pieces then face each other, and only the heap's outside the world
  room: Vec3 | undefined = undefined;
  // m its surface stays from what it lies against; the rules' joint gap when unset
  gap: number | undefined = undefined;
  // The carrier below it: where the liquid it sheds goes
  drain: ReactiveBodyComponent | undefined = undefined;

  // Its burning where the air keeps books of its own, and the askings the air has not answered
  // yet, oldest first: what was asked, the share of it that lay beyond the air's cells, and
  // the J the flame had given its fuel, taken out of what the burning gives the air, and the
  // seconds the asking was for
  burning: Burning | undefined = undefined;
  awaiting: { burns: Burn[]; outside: number; fed: number; span: number }[] = [];

  constructor(props: ReactiveBodyProps) {
    super(ReactiveBodyComponent.componentName);
    this.layers = [props.body];
  }

  recreate(props: ReactiveBodyProps): void {
    this.reset();
    this.layers = [props.body];
  }

  reset(): void {
    super.reset();
    this.layers = [];
    this.layerExchange = 0;
    this.sources = [];
    this.laid = [];
    this.base = [0, 0, 0];
    this.room = undefined;
    this.gap = undefined;
    this.drain = undefined;
    this.burning = undefined;
    this.awaiting = [];
  }

  get body(): Body {
    return this.layers[0];
  }

  set body(body: Body) {
    this.layers = [body];
    this.layerExchange = 0;
    this.burning = undefined;
    this.awaiting = [];
  }

  /** Everything that feeds or drains it from outside now: its own sources and the scene's heat. */
  get acting(): readonly Source[] {
    return this.laid.length > 0 ? [...this.sources, ...this.laid] : this.sources;
  }

  /** The room the whole of it takes, layers and all. */
  get extent(): Extent {
    return wholeExtent(this.layers);
  }

  /** kg the whole of it holds. */
  get mass(): number {
    return wholeMass(this.layers);
  }
}
