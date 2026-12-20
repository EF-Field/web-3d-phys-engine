import { Component } from '../../core/ecs/Component';

/** One group of the host's mesh instances that its casts show and hide together. */
export interface SkillPart {
  // Mesh instances of the group, as MeshRenderComponent addresses them
  instances: readonly number[];
  // Whether the group is drawn while no cast switches it
  shown: boolean;
}

/**
 * One switch of a group on a skill's timeline: from `start` seconds into the cast the group
 * `part` (an index into the component's parts) is shown (`show`) or hidden until `end`
 * (Infinity: for the rest of the cast), and stays so for `linger` seconds more once the window
 * or the cast is over.
 */
export interface SkillPartWindow {
  start: number;
  end: number;
  part: number;
  show: boolean;
  linger: number;
}

export interface SkillPartsComponentProps {
  parts: readonly SkillPart[];
  // By skill id, the switches on its timeline in timeline order
  bySkill: ReadonlyMap<string, readonly SkillPartWindow[]>;
}

/**
 * Groups of a host's model that its skills show and hide (a second set of limbs worn for the
 * length of an attack): SkillPartsSystem draws each group as the cast its SkillCastComponent
 * reports says, and as the group rests between casts.
 */
export class SkillPartsComponent extends Component {
  static componentName = 'SkillParts';

  parts: readonly SkillPart[] = [];
  bySkill: ReadonlyMap<string, readonly SkillPartWindow[]> = new Map();
  // Per part, the switch that outlasts the window that set it: what it shows and the seconds
  // it still has
  lingering: { show: boolean; seconds: number }[] = [];

  constructor(props: SkillPartsComponentProps) {
    super(SkillPartsComponent.componentName);
    this.apply(props);
  }

  recreate(props: SkillPartsComponentProps): void {
    this.reset();
    this.apply(props);
  }

  reset(): void {
    super.reset();
    this.parts = [];
    this.bySkill = new Map();
    this.lingering = [];
  }

  private apply(props: SkillPartsComponentProps): void {
    this.parts = props.parts;
    this.bySkill = props.bySkill;
    this.lingering = props.parts.map(() => ({ show: false, seconds: 0 }));
  }
}
