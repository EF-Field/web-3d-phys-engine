import type { Physics } from '@physics';
import { Component } from '../../core/ecs/Component';

/**
 * What the casts do to the world at once, shapes in world units, the rest in SI; each read once
 * by whatever it moves, by its `serial`:
 * - `push`: the air within the shape takes `impulse` N·s (a blade sweeping through it, a body
 *   walking through it);
 * - `blast`: the air within the cylinder takes `impulse` N·s outward from its axis, along the
 *   ground: the air there set moving at `speed` m/s;
 * - `kick`: everything within the cylinder, the air and what is in it alike, gains `velocity`;
 * - `sweep`: a blade's sweep of the move `move`, from its two ends a frame ago (`before`: from,
 *   then to) to `from`–`to`, `radius` thick, over `dt` seconds: what it hits it carries on at
 *   `transfer` of its speed there and lifts at `lift` m/s.
 */
export type DealtAction = { serial: number } & (
  | { kind: 'push'; shape: Physics.Volume.Shape; impulse: Physics.Vec3 }
  | { kind: 'blast'; shape: Physics.Volume.Cylinder; impulse: number; speed: number }
  | { kind: 'kick'; shape: Physics.Volume.Cylinder; velocity: Physics.Vec3 }
  | {
      kind: 'sweep';
      move: number;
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
 * What the casts hold on the world for as long as it is listed, shapes in world units, the rest
 * in SI; `move` names the effect holding it:
 * - `accelerate`: everything within the cylinder gains `acceleration` m/s²;
 * - `damp`: the motion of everything within it dies away at `rate` per second;
 * - `draw`: everything within it is drawn in toward its axis at `speed` m/s, for `seconds` in all.
 */
export type HeldAction = { move: number } & (
  | { kind: 'accelerate'; shape: Physics.Volume.Cylinder; acceleration: Physics.Vec3 }
  | { kind: 'damp'; shape: Physics.Volume.Cylinder; rate: number }
  | { kind: 'draw'; shape: Physics.Volume.Cylinder; speed: number; seconds: number }
);

/**
 * What the characters' casts and moves do to the world, on the scene's entity (one per world):
 * CastEffectSystem writes `held` anew every frame and adds to `dealt`, numbering each by
 * `serial` (the last one given), and keeps only the latest; `live` lists the moves going on.
 * Whatever they move — the air, the loose props — reads them. `unit` is the world units a metre
 * takes.
 */
export class WorldActionsComponent extends Component {
  static componentName = 'WorldActions';

  unit = 1;
  held: HeldAction[] = [];
  dealt: DealtAction[] = [];
  serial = 0;
  live: number[] = [];

  constructor() {
    super(WorldActionsComponent.componentName);
  }

  recreate(): void {
    this.reset();
  }

  reset(): void {
    super.reset();
    this.unit = 1;
    this.held = [];
    this.dealt = [];
    this.serial = 0;
    this.live = [];
  }
}

/** The actions of `actions` dealt after serial `taken`. */
export function dealtSince(actions: WorldActionsComponent, taken: number): DealtAction[] {
  const { dealt } = actions;
  let first = dealt.length;
  while (first > 0 && dealt[first - 1].serial > taken) first--;
  return dealt.slice(first);
}
