import type { WardrobeSource } from '@ecs/entities/wardrobe';
import { describe, expect, it, vi } from 'vitest';
import { releaseWuwaWardrobeModels, type WuwaDressed } from '../dress';

function dressedIn(ids: string[], drawn: string[]) {
  const sources = new Map(
    ids.map((id) => [id, { id, entity: { id } } as unknown as WardrobeSource]),
  );
  const removeEntity = vi.fn();
  const body = {
    dressed: { world: { removeEntity }, sources },
    models: new Map(ids.map((id) => [id, { source: sources.get(id) }])),
    drawn: new Set(drawn),
  } as unknown as WuwaDressed;
  return { body, sources, removeEntity };
}

describe('releaseWuwaWardrobeModels', () => {
  it('takes off stage what is neither drawn nor in use', () => {
    const { body, sources, removeEntity } = dressedIn(['worn', 'asked', 'left'], ['worn']);
    releaseWuwaWardrobeModels(body, new Set(['asked']));
    expect([...body.models.keys()]).toEqual(['worn', 'asked']);
    expect([...sources.keys()]).toEqual(['worn', 'asked']);
    expect(removeEntity.mock.calls).toEqual([[{ id: 'left' }]]);
  });
});
