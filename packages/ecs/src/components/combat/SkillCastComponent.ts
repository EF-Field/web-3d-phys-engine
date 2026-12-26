import { Component } from '../../core/ecs/Component';

/** How a cast ended: run to its end, or cut short (another cast begun over it, a dodge). */
export type SkillCastEnd = 'completed' | 'interrupted';

/**
 * The skill a character is casting, as its action layer reports it: whatever plays the
 * character's actions calls `begin` when a skill starts, writes `elapsed` every frame it goes
 * on, and calls `end` when it stops, saying whether it ran to its end or was cut short. A skill
 * begun again, the same one or another, is a new cast (`cast` counts them), cutting the
 * previous one short unless that was ended first: whatever it still held ends at the time it
 * had reached.
 */
export class SkillCastComponent extends Component {
  static componentName = 'SkillCast';

  // The skill id, as the content's reader names skills; undefined between casts
  skill: string | undefined = undefined;
  // The cast is played for its look: its effects show, but it is no act of the character's (a
  // clip played by hand over the graph of one under control)
  shown = false;
  // Counts the casts begun, so a recast of the same skill is told from its going on
  cast = 0;
  // Seconds the current cast has played
  elapsed = 0;
  // The stretches of the current cast's timeline a jump passed over, [from, to): what starts
  // there never runs
  skips: { from: number; to: number }[] = [];
  // How the last cast ended
  ended: { cast: number; how: SkillCastEnd } | undefined = undefined;

  constructor() {
    super(SkillCastComponent.componentName);
  }

  begin(skill: string, elapsed = 0, shown = false): void {
    this.end('interrupted');
    this.shown = shown;
    this.skill = skill;
    this.cast++;
    this.elapsed = elapsed;
    this.skips = [];
  }

  /** The skill the character acts on: none for a cast that is only shown. */
  get acting(): string | undefined {
    return this.shown ? undefined : this.skill;
  }

  /** The cast goes on from `elapsed`, ahead of where it was, passing over what lies between. */
  jump(elapsed: number): void {
    if (elapsed > this.elapsed) this.skips.push({ from: this.elapsed, to: elapsed });
    this.elapsed = elapsed;
  }

  /** Whether the cast's timeline passed over `time` in a jump. */
  skipped(time: number): boolean {
    return this.skips.some(({ from, to }) => time > from && time < to);
  }

  /** Ends the cast on, if any, `how`. */
  end(how: SkillCastEnd = 'interrupted'): void {
    if (this.skill === undefined) return;
    this.ended = { cast: this.cast, how };
    this.skill = undefined;
    this.elapsed = 0;
    this.skips = [];
  }

  recreate(): void {
    this.reset();
  }

  reset(): void {
    super.reset();
    this.skill = undefined;
    this.shown = false;
    this.cast = 0;
    this.elapsed = 0;
    this.skips = [];
    this.ended = undefined;
  }
}
