import { SkillCastComponent } from '../../components/combat/SkillCastComponent';
import {
  type SkillDive,
  SkillMovesComponent,
  type SkillMoveWindow,
} from '../../components/combat/SkillMovesComponent';
import type { Entity } from '../../core/ecs/Entity';

/**
 * The window of the cast under way in which the entity moves under the player
 * (SkillMovesComponent), with the share of its duration passed; undefined outside one.
 */
export function skillMoveOf(
  entity: Entity,
): { window: SkillMoveWindow; share: number } | undefined {
  const cast = entity.tryGetComponent(SkillCastComponent);
  const skill = cast?.acting;
  if (skill === undefined) return undefined;
  const windows = entity.tryGetComponent(SkillMovesComponent)?.bySkill.get(skill);
  const window = windows?.find(({ start, end }) => start <= cast!.elapsed && cast!.elapsed < end);
  if (!window) return undefined;
  const share = window.duration > 0 ? (cast!.elapsed - window.start) / window.duration : 1;
  return { window, share: Math.min(share, 1) };
}

/**
 * The dive of the cast under way (SkillMovesComponent.dives); undefined when the cast brings
 * nothing down.
 */
export function skillDiveOf(entity: Entity): SkillDive | undefined {
  const skill = entity.tryGetComponent(SkillCastComponent)?.acting;
  if (skill === undefined) return undefined;
  return entity.tryGetComponent(SkillMovesComponent)?.dives.get(skill);
}
