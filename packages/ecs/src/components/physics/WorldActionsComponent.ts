import type { Physics } from '@physics';
import { Component } from '../../core/ecs/Component';

// The latest dealt actions kept for their readers
const KEPT = 256;

/**
 * What the casts do to the world at once, shapes in world units, the rest in SI; each read once
 * by whatever it moves, by its `serial`:
 * - `push`: the air within the shape takes `impulse` N·s (a blade sweeping through it, a body
 *   walking through it);
 * - `blast`: the air within the cylinder takes `impulse` N·s outward from its axis, along the
 *   ground: the air there set moving at `speed` m/s;
 * - `kick`: every mass within the cylinder, the air and the props alike, gains `velocity`,
 *   scattered about it by up to `spread` of its speed; a `ballistic` one carries what it lifts
 *   clear of the air, on its velocity and gravity alone;
 * - `pull`: every mass within the cylinder, the air and the props alike, is sent in toward its
 *   axis at `speed` m/s for `seconds`;
 * - `sweep`: a blade's sweep of the strike `strike`, from its two ends a frame ago (`before`:
 *   from, then to) to `from`–`to`, `radius` thick, over `dt` seconds: what it hits it carries on
 *   at `transfer` of its speed there and lifts at `lift` m/s.
 * A kick and a pull are body forces given at once: like gravity's, they reach every mass within,
 * whatever lies around it. What a cast holds on a place for a while is a force field entity
 * (ForceFieldComponent), not an action.
 */
export type DealtAction = { serial: number } & (
  | { kind: 'push'; shape: Physics.Volume.Shape; impulse: Physics.Vec3 }
  | { kind: 'blast'; shape: Physics.Volume.Cylinder; impulse: number; speed: number }
  | {
      kind: 'kick';
      shape: Physics.Volume.Cylinder;
      velocity: Physics.Vec3;
      spread: number;
      ballistic: boolean;
    }
  | { kind: 'pull'; shape: Physics.Volume.Cylinder; speed: number; seconds: number }
  | {
      kind: 'sweep';
      strike: number;
      transfer: number;
      lift: number;
      before: [number, number, number, number, number, number];
      from: Physics.Vec3;
      to: Physics.Vec3;
      radius: number;
      dt: number;
    }
);

/**
 * What the characters' casts and moves do to the world at once, on the scene's entity (one per
 * world): ForceFieldSystem and MotionEffectSystem add to `dealt`, numbering each by `serial` (the
 * last one given), and keep only the latest; `sweeping` lists the sweep strikes going on.
 * Whatever they move — the air, the loose props — reads them. `unit` is the world units a metre
 * takes.
 */
export class WorldActionsComponent extends Component {
  static componentName = 'WorldActions';

  unit = 1;
  dealt: DealtAction[] = [];
  serial = 0;
  sweeping: number[] = [];

  constructor() {
    super(WorldActionsComponent.componentName);
  }

  recreate(): void {
    this.reset();
  }

  reset(): void {
    super.reset();
    this.unit = 1;
    // The serial only ever grows: a reader keeps the last serial it took of this component,
    // which a pool may hand out again
    this.dealt = [];
    this.sweeping = [];
  }
}

/** The actions of `actions` dealt after serial `taken`. */
export function dealtSince(actions: WorldActionsComponent, taken: number): DealtAction[] {
  const { dealt } = actions;
  let first = dealt.length;
  while (first > 0 && dealt[first - 1].serial > taken) first--;
  return dealt.slice(first);
}

/** Deals `action` to the world: numbers it, keeps it with the latest. */
export function dealAction(actions: WorldActionsComponent, action: Dealt): void {
  actions.dealt.push({ ...action, serial: ++actions.serial } as DealtAction);
  if (actions.dealt.length > KEPT) actions.dealt.splice(0, actions.dealt.length - KEPT);
}

/** A dealt action before it is numbered. */
export type Dealt = DealtAction extends infer A
  ? A extends DealtAction
    ? Omit<A, 'serial'>
    : never
  : never;
