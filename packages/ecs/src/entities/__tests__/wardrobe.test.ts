import { beforeEach, describe, expect, it } from 'vitest';
import { World } from '../../core/ecs/World';
import { type DressedBody, releaseUnwornSources, type WardrobeSource } from '../wardrobe';

describe('releaseUnwornSources', () => {
  let world: World;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
  });

  function source(id: string, kept?: boolean): WardrobeSource {
    const entity = world.createEntity('object');
    world.addEntity(entity);
    return { id, entity, kept, items: [] } as unknown as WardrobeSource;
  }

  it('takes off stage the sources neither kept nor the wardrobe owner’s', () => {
    const sources = [source('own', true), source('worn'), source('asked'), source('old')];
    const dressed = {
      world,
      sources: new Map(sources.map((candidate) => [candidate.id, candidate])),
    } as unknown as DressedBody;
    const released = releaseUnwornSources(dressed, new Set(['worn', 'asked']));
    expect(released.map(({ id }) => id)).toEqual(['old']);
    expect([...dressed.sources.keys()]).toEqual(['own', 'worn', 'asked']);
    expect(world.getEntityById(sources[3].entity.id)).toBeUndefined();
    expect(world.getEntityById(sources[0].entity.id)).toBe(sources[0].entity);
  });
});
