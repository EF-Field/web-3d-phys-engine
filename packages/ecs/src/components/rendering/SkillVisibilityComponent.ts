import { Component } from '../../core/ecs/Component';

/**
 * What a show / hide on a skill's timeline switches: everything the host draws (`all`), only its
 * own model and the models carried with it (`model`), or only the effects drawn with it
 * (`effects`).
 */
export type SkillVisibilityScope = 'all' | 'model' | 'effects';

/**
 * One show / hide on a skill's timeline: from `start` seconds into the cast, `scope` is shown
 * (`show`) or hidden, until `end` (Infinity: for the rest of the cast).
 */
export interface SkillVisibilityWindow {
  start: number;
  end: number;
  scope: SkillVisibilityScope;
  show: boolean;
}

/** What a host's casts hide at a moment: its model, its effects. */
export interface SkillHidden {
  model: boolean;
  effects: boolean;
}

export interface SkillVisibilityComponentProps {
  // By skill id, the shows and hides on its timeline in timeline order
  bySkill: ReadonlyMap<string, readonly SkillVisibilityWindow[]>;
}

const SHOWN: SkillHidden = { model: false, effects: false };

/**
 * The shows and hides a host's skills put on it (the timeline's ShowHideActorAction): while the
 * cast its SkillCastComponent reports is inside a hide, its model, its effects or both are not
 * drawn (isDrawn). Nothing is hidden between casts.
 */
export class SkillVisibilityComponent extends Component {
  static componentName = 'SkillVisibility';

  bySkill: ReadonlyMap<string, readonly SkillVisibilityWindow[]> = new Map();

  constructor(props: SkillVisibilityComponentProps) {
    super(SkillVisibilityComponent.componentName);
    this.bySkill = props.bySkill;
  }

  /** What the cast of `skill`, `elapsed` seconds in, hides: the windows it is in, later ones winning. */
  hidden(skill: string | undefined, elapsed: number): SkillHidden {
    if (skill === undefined) return SHOWN;
    let model = false;
    let effects = false;
    for (const window of this.bySkill.get(skill) ?? []) {
      if (elapsed < window.start || elapsed >= window.end) continue;
      if (window.scope !== 'effects') model = !window.show;
      if (window.scope !== 'model') effects = !window.show;
    }
    return model || effects ? { model, effects } : SHOWN;
  }

  recreate(props: SkillVisibilityComponentProps): void {
    this.reset();
    this.bySkill = props.bySkill;
  }

  reset(): void {
    super.reset();
    this.bySkill = new Map();
  }
}
