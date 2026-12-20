import { type SkillCastEnd, SkillCastComponent } from '../../components/combat/SkillCastComponent';
import { SkillEffectsComponent } from '../../components/rendering/SkillEffectsComponent';
import { SpawnedHostComponent } from '../../components/combat/SpawnedHostComponent';
import { StateSkillsComponent } from '../../components/combat/StateSkillsComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';

// What the graph plays this frame, as a cast: `played` names the state or clip part, `cast` the
// cast it belongs to
interface Playing {
  played: string;
  cast: string;
  skill: string;
  elapsed: number;
  jumped: boolean;
}

/**
 * Reports the skill a character's animation graph casts (StateSkillsComponent) on its
 * SkillCastComponent, after the graph has played the frame: entering a state that casts a skill
 * begins a cast on the state's clock, a part of the same cast handing over to the next goes on with
 * it, leaving them ends the cast — run to its end when the state played out. A clip played by hand
 * casts on the clip's clock, for show when it plays over the graph. A cast's clock never runs back:
 * one that does (a looped clip wrapping) casts the skill again. A clip whose playhead is sought casts
 * afresh from there, and what its casts brought into the world goes: none of it was played to the
 * new time. A state a jump enters
 * goes on with the cast from where it starts, passing over the timeline between
 * (SkillCastComponent.jump); one that begins a cast passes over the timeline before it.
 */
export class StateSkillSystem extends System {
  constructor() {
    super('StateSkillSystem', SystemPriorities.SKILL_CAST, 'render');
  }

  update(): void {
    for (const entity of this.world.getEntitiesWithComponents([
      StateSkillsComponent,
      SkillCastComponent,
      AnimGraphComponent,
    ])) {
      const anim = entity.getComponent<AnimGraphComponent>(AnimGraphComponent.componentName);
      const states = entity.getComponent<StateSkillsComponent>(StateSkillsComponent.componentName);
      const cast = entity.getComponent<SkillCastComponent>(SkillCastComponent.componentName);
      const shown = anim.over !== undefined;
      if (this.wasSought(states, anim)) {
        cast.end();
        states.played = states.playedCast = undefined;
        this.clearCasts(entity);
      }
      const now = anim.pick ? clipPlaying(states, anim) : statePlaying(states, anim);
      if (now?.played !== states.played) {
        const goesOn = now && states.playedCast === now.cast && cast.skill === now.skill;
        states.played = now?.played;
        states.playedCast = now?.cast;
        if (goesOn && now.jumped) cast.jump(now.elapsed);
        else if (goesOn) cast.elapsed = now.elapsed;
        else {
          cast.end(endOf(anim));
          if (now?.jumped) {
            cast.begin(now.skill, 0, shown);
            cast.jump(now.elapsed);
          } else if (now) cast.begin(now.skill, now.elapsed, shown);
        }
      } else if (now && cast.skill !== undefined) {
        if (now.elapsed < cast.elapsed) {
          cast.end('completed');
          cast.begin(now.skill, now.elapsed, shown);
        } else cast.elapsed = now.elapsed;
      }
    }
  }

  private wasSought(states: StateSkillsComponent, anim: AnimGraphComponent): boolean {
    const graph = anim.pick && anim.posing;
    const last = states.sought;
    states.sought = graph && { graph, seeks: graph.seeks };
    return graph !== undefined && last?.graph === graph && last.seeks !== graph.seeks;
  }

  // Removes the effects and the entities the entity's casts spawned
  private clearCasts(entity: Entity): void {
    const effects = entity.tryGetComponent(SkillEffectsComponent);
    for (const spawned of effects?.spawned ?? []) {
      const effect = this.world.getEntityById(spawned.entity);
      if (effect) this.world.removeEntity(effect);
    }
    for (const host of this.world.getEntitiesWithComponents([SpawnedHostComponent])) {
      if (host.tryGetComponent(SpawnedHostComponent)?.source === entity.id) {
        this.world.removeEntity(host);
      }
    }
  }
}

// How the cast the graph left ended: a clip played by hand runs on through its parts; a state
// that handed over at its exit time played out, any other was cut short
function endOf(anim: AnimGraphComponent): SkillCastEnd {
  return anim.pick || anim.graph?.machine?.playedOut ? 'completed' : 'interrupted';
}

function statePlaying(states: StateSkillsComponent, anim: AnimGraphComponent): Playing | undefined {
  const machine = anim.graph?.machine;
  const state = machine?.current;
  const entry = state !== undefined ? states.byState[state] : undefined;
  if (!entry) return undefined;
  return {
    played: state!,
    cast: entry.cast,
    skill: entry.skill,
    elapsed: entry.offset + machine!.elapsed,
    jumped: entry.jumped ?? false,
  };
}

function clipPlaying(states: StateSkillsComponent, anim: AnimGraphComponent): Playing | undefined {
  const clip = anim.pick!.clip;
  const time = anim.current?.time;
  if (time === undefined) return undefined;
  const parts = states.byClip[clip] ?? [];
  const k = parts.findIndex((part) => part.from <= time && time < part.to);
  if (k < 0) return undefined;
  const part = parts[k];
  return {
    played: `${clip}#${k}`,
    cast: clip,
    skill: part.skill,
    elapsed: part.offset + (time - part.from) / part.speed,
    jumped: false,
  };
}
