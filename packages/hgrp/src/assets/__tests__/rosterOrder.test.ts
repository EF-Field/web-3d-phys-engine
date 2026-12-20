import { expect, it } from 'vitest';
import { compareHGRPRelease } from '../roster';

it('orders folders by character id, a variant after its character, the unnamed last', () => {
  const ids = new Map(
    Object.entries({
      minghe: 'chr_0037_minghe',
      chenpast: 'chr_0037_minghe',
      pelica: 'chr_0004_pelica',
      aglina: 'chr_0013_aglina',
    }).map(([folder, charId]) => [folder, { charId }]),
  );
  const folders = ['aglina', 'beast', 'chenpast', 'minghe', 'pelica'];
  expect(folders.sort(compareHGRPRelease(ids))).toEqual([
    'pelica',
    'aglina',
    'minghe',
    'chenpast',
    'beast',
  ]);
});
