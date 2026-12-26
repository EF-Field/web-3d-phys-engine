import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { AnimatorStateComponent } from '../../components/rendering/AnimatorStateComponent';
import { AnimCurvesComponent } from '../../components/rendering/AnimCurvesComponent';
import { ParameterVisibilityComponent } from '../../components/rendering/ParameterVisibilityComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { clipTagged } from '@animation/clip/tags';

/**
 * Shows and hides the parts bound by each ParameterVisibilityComponent from this frame's
 * animation curves (AnimCurvesComponent, sampled by SkeletalAnimationSystem): a part shows while
 * its parameter is below the threshold and every part carrying it shows.
 */
export class ParameterVisibilitySystem extends System {
  constructor() {
    super('ParameterVisibilitySystem', SystemPriorities.PARAMETER_VISIBILITY, 'render');
  }

  update(): void {
    for (const entity of this.world.getEntitiesWithComponents([
      ParameterVisibilityComponent,
      MeshRenderComponent,
    ])) {
      const visibility = entity.getComponent<ParameterVisibilityComponent>(
        ParameterVisibilityComponent.componentName,
      );
      const render = entity.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName);
      const curves = entity.tryGetComponent(AnimCurvesComponent)?.values;
      const clip = entity.tryGetComponent(AnimGraphComponent)?.current?.clip;
      const gate =
        !visibility.animatorStatesOnly ||
        playsAnimatorState(entity) ||
        clipTagged(clip, visibility.alsoIn);
      const own = visibility.bindings.map(
        ({ parameter, shownIn }) =>
          gate &&
          (parameter === null ||
            (shownIn !== undefined && clipTagged(clip, shownIn)) ||
            (curves?.get(parameter) ?? visibility.defaultValue) < visibility.hiddenFrom),
      );
      visibility.shown = visibility.bindings.map((_, index) => {
        for (let part: number | undefined = index; part !== undefined;) {
          if (!own[part]) return false;
          part = visibility.bindings[part].host;
        }
        return true;
      });
      visibility.bindings.forEach(({ instances }, index) => {
        for (const instance of instances) {
          render.setInstanceVisible(instance, visibility.shown[index]);
        }
      });
    }
  }
}

// Whether the entity plays a state of its own Animator controller
function playsAnimatorState(entity: Entity): boolean {
  const state = entity.tryGetComponent(AnimGraphComponent)?.current?.state;
  return state !== undefined && !!entity.tryGetComponent(AnimatorStateComponent)?.stateAt(state);
}
