import { SkillCastComponent } from '../../components/combat/SkillCastComponent';
import {
  type SkillWeaponMount,
  SkillWeaponComponent,
  type SkillWeaponTimeline,
} from '../../components/combat/SkillWeaponComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { SocketComponent } from '../../components/rendering/SocketComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';
import { clipTagged } from '@animation/clip/tags';
import type { AnimGraphInstance } from '@animation/graph/program';

/**
 * Plays the host's cast on each SkillWeaponComponent's weapon, after the cast is known for the
 * frame: the timeline's parameter writes go to the weapon's own graph as the cast passes their
 * frames (taken by the graph on its next step), and the visibility the cast set last holds
 * until the cast ends; outside a cast's say the weapon shows as its idle / fight rule has it.
 * The host's clip decides its weapon state, and the state the mount the weapon is carried on.
 * A cast stopped before an animation's end gets that animation's interruption write. A mount
 * move holds from its start to its end and puts the weapon on the socket SocketSystem then
 * places it by.
 */
export class SkillWeaponSystem extends System {
  constructor() {
    super('SkillWeaponSystem', SystemPriorities.SKILL_EFFECTS, 'render');
  }

  update(): void {
    for (const entity of this.world.getEntitiesWithComponents([
      SkillWeaponComponent,
      MeshRenderComponent,
    ])) {
      const weapon = entity.getComponent<SkillWeaponComponent>(SkillWeaponComponent.componentName);
      const render = entity.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName);
      const graph = entity.tryGetComponent(AnimGraphComponent)?.graph;
      const host = this.world.getEntityById(weapon.host);
      const cast = host?.tryGetComponent(SkillCastComponent);

      if (cast?.cast !== weapon.seenCast || cast?.skill !== weapon.seenSkill) {
        const ended = weapon.seenSkill && weapon.bySkill.get(weapon.seenSkill);
        if (ended && graph) interrupt(ended, weapon.seenElapsed, graph);
        weapon.seenCast = cast?.cast ?? 0;
        weapon.seenSkill = cast?.skill;
        weapon.seenElapsed = Number.NEGATIVE_INFINITY;
      }
      const timeline = weapon.seenSkill ? weapon.bySkill.get(weapon.seenSkill) : undefined;
      const to = cast?.elapsed ?? 0;
      const clip = host?.tryGetComponent(AnimGraphComponent)?.current?.clip;
      const state = clipTagged(clip, weapon.fightTags) ? 'fight' : 'idle';
      let visible: boolean | undefined;
      let mount: SkillWeaponMount | undefined = weapon.mounts[state];
      if (timeline && cast) {
        for (const entry of timeline.visibility) if (entry.start <= to) visible = entry.visible;
        for (const entry of timeline.mounts) {
          if (entry.start <= to && to < entry.end && entry[state]) mount = entry[state];
        }
      }
      visible ??= weapon.shown[state];
      // A state the weapon has no node in keeps it off the host
      if (!mount || clipTagged(clip, weapon.absentIn)) visible = false;
      // Restart before this frame's writes, so a trigger on the frame that shows it survives
      if (visible && !weapon.wasShown) graph?.restart();
      weapon.wasShown = visible;
      if (timeline && cast) {
        const from = weapon.seenElapsed;
        if (graph) {
          for (const animation of timeline.animations) {
            const skipped = cast.skipped(animation.start);
            if (from < animation.start && animation.start <= to && !skipped) {
              graph.apply(animation.set);
            }
            if (animation.onEnd && !skipped && from < animation.end && animation.end <= to) {
              graph.apply(animation.onEnd);
            }
          }
        }
        weapon.seenElapsed = to;
      }
      const socket = entity.tryGetComponent(SocketComponent);
      if (mount && socket && (socket.node !== mount.node || socket.local !== mount.local)) {
        socket.node = mount.node;
        socket.local = mount.local;
      }
      const posed =
        (host?.tryGetComponent(SkeletonComponent)?.initialized ?? false) &&
        (entity.tryGetComponent(SkeletonComponent)?.initialized ?? true);
      render.visible = visible && posed;
    }
  }
}

// The interruption writes of the animations a cast stopped at `elapsed` left under way
function interrupt(timeline: SkillWeaponTimeline, elapsed: number, graph: AnimGraphInstance): void {
  for (const animation of timeline.animations) {
    if (animation.onInterrupt && animation.start <= elapsed && elapsed < animation.end) {
      graph.apply(animation.onInterrupt);
    }
  }
}
