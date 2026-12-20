import { SkillCastComponent } from '../../components/combat/SkillCastComponent';
import { SkillPartsComponent } from '../../components/rendering/SkillPartsComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';

/**
 * Shows and hides the groups of each SkillPartsComponent: a group is drawn as the last window of
 * the running cast that holds it says, then as that window said for the seconds it lingers, and
 * otherwise as the group rests.
 */
export class SkillPartsSystem extends System {
  constructor() {
    super('SkillPartsSystem', SystemPriorities.ANIMATION_DRIVEN, 'render');
  }

  update(deltaTime: number): void {
    for (const entity of this.world.getEntitiesWithComponents([
      SkillPartsComponent,
      MeshRenderComponent,
    ])) {
      const parts = entity.getComponent<SkillPartsComponent>(SkillPartsComponent.componentName);
      const render = entity.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName);
      const cast = entity.tryGetComponent(SkillCastComponent);
      const windows = (cast?.skill !== undefined && parts.bySkill.get(cast.skill)) || [];
      const held: (boolean | undefined)[] = parts.parts.map(() => undefined);
      for (const window of windows) {
        if (cast!.elapsed < window.start || cast!.elapsed >= window.end) continue;
        if (cast!.skipped(window.start)) continue;
        held[window.part] = window.show;
        parts.lingering[window.part] = { show: window.show, seconds: window.linger };
      }
      parts.parts.forEach((part, index) => {
        let shown = held[index];
        if (shown === undefined) {
          const lingering = parts.lingering[index];
          shown = lingering.seconds > 0 ? lingering.show : part.shown;
          lingering.seconds -= deltaTime;
        }
        for (const instance of part.instances) render.setInstanceVisible(instance, shown);
      });
    }
  }
}
