import { MeshRenderComponent } from '../components/rendering/render/MeshRenderComponent';
import type { Entity } from '../core/ecs/Entity';
import { preloadEntities } from '../systems/rendering/preload';

/** A change of clothes as a stage carries it out. */
export interface OutfitChange {
  // Brings on stage, hidden, every model the outfit wears of
  load(): Promise<unknown>;
  // The wardrobe's models on stage
  entities(): readonly Entity[];
  // Whether this change is still the one asked for: an earlier one still loading gives way
  current(): boolean;
  // Draws the outfit (dressBody)
  dress(): void;
}

/**
 * Carries out a change of clothes: loads what it wears, makes the models new on stage ready to
 * draw before anything worn gives way to them, then draws the outfit and shows them. Returns
 * whether it was drawn, false for a change a later one overtook.
 */
export async function wearOutfit(change: OutfitChange): Promise<boolean> {
  await change.load();
  const hidden = change
    .entities()
    .map((entity) => ({
      entity,
      render: entity.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName),
    }))
    .filter(({ render }) => !render.visible);
  await preloadEntities(hidden.map(({ entity }) => entity));
  if (!change.current()) return false;
  change.dress();
  for (const { render } of hidden) render.visible = true;
  return true;
}
