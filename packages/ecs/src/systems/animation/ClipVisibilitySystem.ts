import type { AnimPlayback } from '@animation/graph/program';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import {
  type ClipSpan,
  ClipVisibilityComponent,
} from '../../components/rendering/ClipVisibilityComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';

/**
 * Shows and hides every ClipVisibilityComponent's entity by the clip its driver plays. It is
 * worked out from the playback each frame, so a clip sought, replaced or looped needs no reset.
 */
export class ClipVisibilitySystem extends System {
  constructor() {
    super('ClipVisibilitySystem', SystemPriorities.ANIMATION_DRIVEN, 'render');
  }

  update(): void {
    for (const entity of this.world.getEntitiesWithComponents([
      ClipVisibilityComponent,
      MeshRenderComponent,
    ])) {
      const visibility = entity.getComponent<ClipVisibilityComponent>(
        ClipVisibilityComponent.componentName,
      );
      const driver = this.world.getEntityById(visibility.driver);
      const playing = driver?.tryGetComponent(AnimGraphComponent)?.current;
      // What a hidden driver carries is hidden with it
      const shown =
        driver?.tryGetComponent(MeshRenderComponent)?.visible !== false &&
        !reached(visibility.hiddenIn, playing) &&
        (visibility.visible || reached(visibility.shownIn, playing));
      entity.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName).visible = shown;
    }
  }
}

// Whether the playback is within one of the spans; never once a clip that does not loop has played out
function reached(spans: readonly ClipSpan[], playing: AnimPlayback | undefined): boolean {
  if (!playing) return false;
  const { clip, loop, elapsed, speed, time } = playing;
  if (!loop && elapsed * speed >= clip.duration) return false;
  return spans.some(
    (span) =>
      span.clip === clip.name &&
      time >= (span.start ?? 0) &&
      (span.end === undefined || time < span.end),
  );
}
