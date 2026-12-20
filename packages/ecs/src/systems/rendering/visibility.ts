import { SkillCastComponent } from '../../components/combat/SkillCastComponent';
import { SpawnedHostComponent } from '../../components/combat/SpawnedHostComponent';
import { SquadMemberComponent } from '../../components/movement/SquadMemberComponent';
import { InstanceRenderComponent } from '../../components/rendering/InstanceRenderComponent';
import { ParameterVisibilityComponent } from '../../components/rendering/ParameterVisibilityComponent';
import { ParticleRenderComponent } from '../../components/rendering/ParticleRenderComponent';
import {
  SkillVisibilityComponent,
  type SkillHidden,
} from '../../components/rendering/SkillVisibilityComponent';
import { UltimateShowComponent } from '../../components/rendering/UltimateShowComponent';
import { VisibilityParentComponent } from '../../components/rendering/VisibilityParentComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import type { Entity } from '../../core/ecs/Entity';
import type { World } from '../../core/ecs/World';

// An entity's own switch: its mesh render component's, else its particle batches', else its
// instance batches', else on
function ownVisible(entity: Entity): boolean {
  const mesh = entity.tryGetComponent(MeshRenderComponent);
  if (mesh) return mesh.visible;
  const particles = entity.tryGetComponent(ParticleRenderComponent);
  if (particles) return particles.visible;
  return entity.tryGetComponent(InstanceRenderComponent)?.visible ?? true;
}

// What the skill an entity is casting hides of it now (SkillVisibilityComponent)
function hiddenBySkill(entity: Entity): SkillHidden | undefined {
  const visibility = entity.tryGetComponent(SkillVisibilityComponent);
  if (!visibility) return undefined;
  const cast = entity.tryGetComponent(SkillCastComponent);
  return cast ? visibility.hidden(cast.skill, cast.elapsed) : undefined;
}

/**
 * Whether an entity is drawn this frame: its own switch, and its visibility parent's
 * (VisibilityParentComponent), up the chain, and the parent's part it hangs on. An entity whose
 * parent is gone is not drawn. A skill that hides a host's model (SkillVisibilityComponent)
 * hides the host's meshes and the models drawn with it (its weapons); one that hides its effects
 * hides whatever hangs on it through an effect entity. An entity a skill spawned is an actor of
 * its own: what hides its caster hides neither it nor what hangs on it, as where a double takes
 * the caster's place.
 */
export function isDrawn(world: World, entity: Entity): boolean {
  // A model is what draws meshes; a light the host carries is neither model nor effect
  const model = !!entity.tryGetComponent(MeshRenderComponent);
  let viaEffect = entity.type === 'effect';
  let ownActor = false;
  for (let current: Entity | undefined = entity; current;) {
    if (!ownVisible(current)) return false;
    const hidden = ownActor ? undefined : hiddenBySkill(current);
    if (hidden && (viaEffect ? hidden.effects : model && hidden.model)) return false;
    if (current.type === 'effect') viaEffect = true;
    if (current.tryGetComponent(SpawnedHostComponent)) ownActor = true;
    const link = current.tryGetComponent(VisibilityParentComponent);
    if (!link) return true;
    current = world.getEntityById(link.parent);
    if (!current) return false;
    if (link.part !== undefined) {
      const parts = current.tryGetComponent(ParameterVisibilityComponent);
      if (parts && !parts.shown[link.part]) return false;
    }
  }
  return true;
}

/**
 * What an ultimate show leaves in view besides its casters. The game culls the whole squad;
 * `showSquad` keeps the casters' squad mates (SquadMemberComponent) and what is drawn with them,
 * the level still culled.
 */
export const ultimateShowSettings = { showSquad: false };

/**
 * The casters whose ultimate show is on this frame (UltimateShowComponent); undefined when
 * none is, and the camera draws everything.
 */
export function ultimateShowCasters(world: World): ReadonlySet<string> | undefined {
  let casters: Set<string> | undefined;
  for (const entity of world.getEntitiesWithComponents([
    UltimateShowComponent,
    SkillCastComponent,
  ])) {
    const cast = entity.getComponent<SkillCastComponent>(SkillCastComponent.componentName);
    const show = entity.getComponent<UltimateShowComponent>(UltimateShowComponent.componentName);
    if (show.showing(cast.skill, cast.elapsed)) (casters ??= new Set()).add(entity.id);
  }
  return casters;
}

/**
 * Whether the camera's culling lets an entity through: with no ultimate show on, everything;
 * during one, the casters (`casters`, ultimateShowCasters) and what is drawn with them, the
 * entity at the top of its VisibilityParentComponent chain being a caster — or a squad member,
 * when ultimateShowSettings keeps the squad.
 */
export function passesCulling(
  world: World,
  entity: Entity,
  casters: ReadonlySet<string> | undefined,
): boolean {
  if (!casters) return true;
  for (let current: Entity | undefined = entity; current;) {
    const link = current.tryGetComponent(VisibilityParentComponent);
    if (!link) {
      return (
        casters.has(current.id) ||
        (ultimateShowSettings.showSquad && !!current.tryGetComponent(SquadMemberComponent))
      );
    }
    current = world.getEntityById(link.parent);
  }
  return false;
}
