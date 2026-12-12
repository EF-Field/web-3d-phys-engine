import { beforeEach, describe, expect, it } from 'vitest';
import { World } from '../../../core/ecs/World';
import { DEBUG_VIEWS, debugViewShown, hideDebugView, showDebugView } from '../bundle';

describe('debug views', () => {
  let world: World;

  beforeEach(() => {
    Reflect.set(World, 'instance', undefined);
    world = new World();
  });

  const names = () => [...world.systems.keys()].sort();

  it('registers no system of a view that is off, and each view on its own', () => {
    expect(names()).toEqual([]);
    showDebugView(world, 'strikeView', { hidden: new Set(), fade: 3 });
    expect(names()).toEqual(['StrikeViewSystem']);
    showDebugView(world, 'selectionMarkers');
    expect(names()).toEqual(['SelectionMarkerSystem', 'StrikeViewSystem']);
    hideDebugView(world, 'strikeView');
    expect(names()).toEqual(['SelectionMarkerSystem']);
    hideDebugView(world, 'selectionMarkers');
    expect(names()).toEqual([]);
    for (const view of Object.keys(DEBUG_VIEWS) as (keyof typeof DEBUG_VIEWS)[]) {
      expect(debugViewShown(world, view)).toBe(false);
    }
  });
});
