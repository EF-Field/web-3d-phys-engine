import { describe, expect, it } from 'vitest';
import type { HGRPCombat } from '@hgrp/readers/combat';
import { HGRP_FIRE_OPEN, hgrpHooksByFire } from '../fire';

const lay = (kind: string) => ({
  action: { kind: 'effect', effect: { kind: 'lay', effect: { kind } } },
});

describe('fire on the stage', () => {
  it('is closed: a cast lays no heat, and everything else it does', () => {
    const sweep = { action: { kind: 'effect', effect: { kind: 'sweep' } } };
    const ends = { action: { kind: 'endChannel' } };
    const hooks = [lay('heat'), lay('blast'), sweep, ends] as unknown as HGRPCombat['hooks'];
    expect(HGRP_FIRE_OPEN).toBe(false);
    expect(hgrpHooksByFire(hooks)).toEqual(hooks.slice(1));
    expect(hgrpHooksByFire(hooks, true)).toBe(hooks);
  });
});
