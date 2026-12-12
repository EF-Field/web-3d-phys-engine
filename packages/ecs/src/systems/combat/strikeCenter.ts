import { mat4, vec3 } from 'gl-matrix';
import type { StrikeCenter } from '../../components/combat/PropStrikesComponent';
import { SkillSpawnsComponent } from '../../components/combat/SkillSpawnsComponent';
import { SpawnedHostComponent } from '../../components/combat/SpawnedHostComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import type { Entity } from '../../core/ecs/Entity';
import type { World } from '../../core/ecs/World';

/**
 * Where a strike of `caster`'s cast centers, world units: on the caster, on the entity its cast
 * spawned last, or on the first target its cast keeps under a context name. Undefined while the
 * cast has not found it.
 */
export function strikeCenterOf(
  world: World,
  caster: Entity,
  center: StrikeCenter,
  scratch: mat4 = mat4.create(),
): vec3 | undefined {
  let from: Entity | undefined = caster;
  if (center === 'spawned') {
    for (const spawned of world.getEntitiesWithComponents([
      SpawnedHostComponent,
      Transform3DComponent,
    ])) {
      const host = spawned.getComponent<SpawnedHostComponent>(SpawnedHostComponent.componentName);
      if (host.owner === caster.id && (from === caster || spawned.numericId > from!.numericId)) {
        from = spawned;
      }
    }
  } else if (typeof center === 'object') {
    const [first] = caster.tryGetComponent(SkillSpawnsComponent)?.context.get(center.context) ?? [];
    if (!first) return undefined;
    if ('point' in first) return vec3.clone(first.point);
    from = world.getEntityById(first.entity);
  }
  const placement = from?.tryGetComponent(Transform3DComponent)?.getWorldMatrix(scratch);
  return placement && mat4.getTranslation(vec3.create(), placement);
}
