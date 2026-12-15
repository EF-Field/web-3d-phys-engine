import { mat4, quat, vec3 } from 'gl-matrix';
import type { CastCenter } from '../../components/combat/CastEffectsComponent';
import { SkillSpawnsComponent } from '../../components/combat/SkillSpawnsComponent';
import { SpawnedHostComponent } from '../../components/combat/SpawnedHostComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import type { Entity } from '../../core/ecs/Entity';
import type { World } from '../../core/ecs/World';

/**
 * Where an effect of `caster`'s cast centers, world units: on the caster, on the entity its cast
 * spawned last, on the first target its cast keeps under a context name, or at a place in the
 * caster's frame (`unit` world units a metre). Undefined while the cast has not found it.
 */
export function castCenterOf(
  world: World,
  caster: Entity,
  center: CastCenter,
  unit: number,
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
  } else if (typeof center === 'object' && 'onCaster' in center) {
    const placement = caster.tryGetComponent(Transform3DComponent)?.getWorldMatrix(scratch);
    if (!placement) return undefined;
    const offset = vec3.scale(vec3.create(), center.onCaster, unit);
    vec3.transformQuat(offset, offset, mat4.getRotation(quat.create(), placement));
    return vec3.add(offset, offset, mat4.getTranslation(vec3.create(), placement));
  } else if (typeof center === 'object') {
    const [first] = caster.tryGetComponent(SkillSpawnsComponent)?.context.get(center.context) ?? [];
    if (!first) return undefined;
    if ('point' in first) return vec3.clone(first.point);
    from = world.getEntityById(first.entity);
  }
  const placement = from?.tryGetComponent(Transform3DComponent)?.getWorldMatrix(scratch);
  return placement && mat4.getTranslation(vec3.create(), placement);
}
