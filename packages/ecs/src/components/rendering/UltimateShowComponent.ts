import { Component } from '../../core/ecs/Component';

/** One ultimate show on a skill's timeline: from `start` to `end` seconds into the cast. */
export interface UltimateShowWindow {
  start: number;
  end: number;
}

export interface UltimateShowComponentProps {
  // By skill id, the shows on its timeline
  bySkill: ReadonlyMap<string, readonly UltimateShowWindow[]>;
}

/**
 * The ultimate shows of a host's skills (windows of their timelines): while the cast its
 * SkillCastComponent reports is inside one, the camera draws only the host and what is drawn with
 * it (the caster and its effects go on a layer of their own and the main camera culls everything
 * else): the level, the other characters and their effects drop out.
 */
export class UltimateShowComponent extends Component {
  static componentName = 'UltimateShow';

  bySkill: ReadonlyMap<string, readonly UltimateShowWindow[]> = new Map();

  constructor(props: UltimateShowComponentProps) {
    super(UltimateShowComponent.componentName);
    this.bySkill = props.bySkill;
  }

  /** Whether the cast of `skill`, `elapsed` seconds in, is inside one of its shows. */
  showing(skill: string | undefined, elapsed: number): boolean {
    if (skill === undefined) return false;
    return (this.bySkill.get(skill) ?? []).some(
      (window) => elapsed >= window.start && elapsed < window.end,
    );
  }

  recreate(props: UltimateShowComponentProps): void {
    this.reset();
    this.bySkill = props.bySkill;
  }

  reset(): void {
    super.reset();
    this.bySkill = new Map();
  }
}
