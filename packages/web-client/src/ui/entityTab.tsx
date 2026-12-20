import type { World } from '@ecs/core/ecs/World';
import type { DebugTab } from './debugPanel';
import { EntityInspector } from './inspector/EntityInspector';

// Every entity the world holds that declares an inspectable component. The tab is
// stage-independent on purpose: what it lists comes from the world, and the entities bootApp
// creates (plane, coordinate, camera) belong to no stage.
export function createEntityTab(world: World): DebugTab {
  return { id: 'entities', label: 'Entities', render: () => <EntityInspector world={world} /> };
}
