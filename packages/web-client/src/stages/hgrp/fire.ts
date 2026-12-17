import type { HGRPCombat } from '@hgrp/readers/combat';

// Whether anything on the stage can be set on fire by the player: the fire the physics panel
// lights, and the heat the characters' burning hits lay. Off, both are out of reach, while what
// burning is made of (the reactions, the props' matter) stays as it is and its tests run on it
export const HGRP_FIRE_OPEN: boolean = false;

/** `hooks` without those that lay heat, while fire is closed. */
export function hgrpHooksByFire(hooks: HGRPCombat['hooks'], open = HGRP_FIRE_OPEN) {
  if (open) return hooks;
  return hooks.filter(
    ({ action }) =>
      !(
        action.kind === 'effect' &&
        action.effect.kind === 'lay' &&
        action.effect.effect.kind === 'heat'
      ),
  );
}
