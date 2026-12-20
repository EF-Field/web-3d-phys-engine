import { LightGroupsComponent } from '../../components/rendering/LightGroupsComponent';
import { LightSource3DComponent } from '../../components/rendering/LightSource3DComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';

/**
 * Steps every LightGroupsComponent's cross-fade toward its target group and writes each member
 * light's `weight`: a faded member takes its group's alpha, an unfaded one is on while its group
 * is lit at all, and a member of a dark group is off.
 */
export class LightGroupSystem extends System {
  constructor() {
    super('LightGroupSystem', SystemPriorities.LIGHT_GROUPS, 'render', { clock: 'presentation' });
  }

  update(deltaTime: number): void {
    for (const entity of this.world.getEntitiesWithComponents([LightGroupsComponent])) {
      const groups = entity.getComponent<LightGroupsComponent>(LightGroupsComponent.componentName);
      stepLightGroups(groups, deltaTime);
      for (const [name, members] of groups.groups) {
        const alpha = groups.alpha.get(name);
        for (const member of members) {
          const light = this.world
            .getEntityById(member.light)
            ?.tryGetComponent(LightSource3DComponent);
          if (!light) continue;
          light.weight = alpha === undefined ? 0 : member.faded ? alpha : 1;
        }
      }
    }
  }
}

/** Raises the target group's alpha toward 1 and lowers every other lit group's toward 0. */
export function stepLightGroups(groups: LightGroupsComponent, deltaTime: number): void {
  const { target, alpha } = groups;
  const step = deltaTime / groups.fadeSeconds;
  if (target !== undefined && !alpha.has(target)) alpha.set(target, 0);
  for (const [group, value] of alpha) {
    const next = group === target ? Math.min(value + step, 1) : value - step;
    if (next <= 0) alpha.delete(group);
    else alpha.set(group, next);
  }
}
