import { Component } from '../../core/ecs/Component';

/**
 * A stretch of a skill's cast, seconds of its timeline [start, end), in which the caster moves
 * the way the player asks without leaving the skill: at `speed(t)` units/s, `t` the share of
 * `duration` seconds passed since `start` (0 → 1, held past it), turning toward the way it
 * moves when `faceMove` (else keeping its facing): at `turnSpeed` radians/s, or as it turns
 * walking without one.
 */
export interface SkillMoveWindow {
  start: number;
  end: number;
  duration: number;
  speed: (share: number) => number;
  faceMove: boolean;
  turnSpeed?: number;
}

/**
 * A skill cast in the air that brings the caster down: carried by its clips' root motion, height
 * included, while they move it (their RootMotionWeight), and falling straight at `speed` units/s
 * (the character's own fastest fall without one) while they do not, until it is down. Clips that
 * are weighted to move the caster yet never bring it down (`descends` false) carry it only for
 * the first `start` seconds of the cast.
 */
export interface SkillDive {
  start: number;
  descends: boolean;
  speed?: number;
}

export interface SkillMovesProps {
  bySkill: ReadonlyMap<string, readonly SkillMoveWindow[]>;
  dives?: ReadonlyMap<string, SkillDive>;
}

/**
 * The windows of its skills in which a character moves under the player (skillMoveOf), and the
 * skills that drop it from the air (skillDiveOf).
 */
export class SkillMovesComponent extends Component {
  static componentName = 'SkillMoves';

  bySkill: ReadonlyMap<string, readonly SkillMoveWindow[]> = new Map();
  dives: ReadonlyMap<string, SkillDive> = new Map();

  constructor(props: SkillMovesProps) {
    super(SkillMovesComponent.componentName);
    this.assign(props);
  }

  recreate(props: SkillMovesProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.bySkill = new Map();
    this.dives = new Map();
  }

  private assign(props: SkillMovesProps): void {
    this.bySkill = props.bySkill;
    this.dives = props.dives ?? new Map();
  }
}
