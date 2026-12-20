import { describe, expect, it } from 'vitest';
import { AssetRegistry } from '../AssetRegistry';

function registry() {
  const assets = new AssetRegistry();
  const evicted: string[] = [];
  assets.onEvicted((id) => evicted.push(id));
  return { assets, evicted };
}

const closable = () => ({
  closed: false,
  close() {
    this.closed = true;
  },
});

describe('AssetRegistry lifetime', () => {
  it('evicts a model once its last user goes, then the textures only it used', () => {
    const { assets, evicted } = registry();
    const shared = closable();
    assets.register('t_shared', shared as never, { type: 'texture', dependencies: [] });
    assets.register('t_own', closable() as never, { type: 'texture', dependencies: [] });
    assets.register('a', {} as never, { type: 'gltf', dependencies: ['t_shared', 't_own'] });
    assets.register('b', {} as never, { type: 'gltf', dependencies: ['t_shared'] });
    assets.acquire('a');
    assets.acquire('b');

    assets.release('a');
    assets.collect();
    expect(evicted).toEqual(['a', 't_own']);
    expect(assets.getAssetDescriptor('t_shared')).toBeDefined();
    expect(shared.closed).toBe(false);

    assets.release('b');
    assets.collect();
    expect(evicted).toEqual(['a', 't_own', 'b', 't_shared']);
    expect(shared.closed).toBe(true);
  });

  it('keeps an asset taken up again before the collect', () => {
    const { assets, evicted } = registry();
    assets.register('a', {} as never, { type: 'gltf', dependencies: [] });
    assets.acquire('a');
    assets.release('a');
    assets.acquire('a');
    assets.collect();
    expect(evicted).toEqual([]);
  });

  it('keeps an asset a loader found loaded, until a user of it goes', () => {
    const { assets, evicted } = registry();
    expect(assets.reuse('a')).toBe(false);
    assets.register('a', {} as never, { type: 'gltf', dependencies: [] });
    assets.acquire('a');
    assets.release('a');
    expect(assets.reuse('a')).toBe(true);
    assets.collect();
    expect(evicted).toEqual([]);
    assets.acquire('a');
    assets.release('a');
    assets.collect();
    expect(evicted).toEqual(['a']);
  });

  it('never evicts an asset no one has used yet, nor a persistent one', () => {
    const { assets, evicted } = registry();
    assets.register('loaded_ahead', {} as never, { type: 'gltf', dependencies: [] });
    assets.register('library', {} as never, { type: 'gltf', dependencies: [] });
    assets.persist('library');
    assets.acquire('library');
    assets.release('library');
    assets.collect();
    expect(evicted).toEqual([]);
  });

  it('counts a use that begins before the load ends', () => {
    const { assets, evicted } = registry();
    assets.acquire('a');
    assets.register('a', {} as never, { type: 'gltf', dependencies: [] });
    assets.collect();
    expect(evicted).toEqual([]);
    assets.release('a');
    assets.collect();
    expect(evicted).toEqual(['a']);
  });
});
