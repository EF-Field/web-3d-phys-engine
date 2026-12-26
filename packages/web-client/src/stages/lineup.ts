import type { Entity } from '@ecs/core/ecs/Entity';
import { entityWorldScale, jointWorldPosition, type WorldSphere } from '@ecs/utils/worldBounds';
import type { ModelBounds } from '@renderer/assets/modelBounds';

/**
 * The centres of a row of things `widths` wide, `gap` apart, the row centred on 0: a stage's
 * characters standing side by side.
 */
export function rowSlots(widths: readonly number[], gap: number): number[] {
  const total =
    widths.reduce((sum, width) => sum + width, 0) + gap * Math.max(widths.length - 1, 0);
  let cursor = -total / 2;
  return widths.map((width) => {
    const slot = cursor + width / 2;
    cursor += width + gap;
    return slot;
  });
}

// The head's radius as a share of the body's bind-pose height
const HEAD_SHARE = 0.09;

/**
 * A world-space sphere around a character's head, posed as it is this frame: node `head`'s
 * position, with a radius taken as a share of the height of the model's `bounds`. Undefined until
 * the skeleton has been posed.
 */
export function headSphere(
  entity: Entity,
  head: number,
  bounds: ModelBounds,
): WorldSphere | undefined {
  const center = jointWorldPosition(entity, head);
  const scale = entityWorldScale(entity);
  if (!center || !scale) return undefined;
  return { center, radius: (bounds.max[1] - bounds.min[1]) * HEAD_SHARE * scale };
}
