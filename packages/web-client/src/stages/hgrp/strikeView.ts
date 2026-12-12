import type { StrikeCategory } from '@ecs/components/physics/StrikeTraceComponent';
import type { World } from '@ecs/core/ecs/World';
import { debugViewShown, hideDebugView, showDebugView } from '@ecs/systems/debug/bundle';
import type { ParamSchema, ParamValues } from '@renderer/params/schema';
import { hgrpStage } from './characters';

/**
 * Whether the volumes the strikes act with are left drawn, which of them, and for how long: the
 * blades' sweeps, the moves' hit areas by their data (on the caster's root, or on a frame the
 * data does not name), the blasts and the kicks.
 */
export const STRIKE_VIEW_PARAMS = {
  showStrikes: { type: 'bool', default: false },
  showSweeps: { type: 'bool', default: true },
  showHitAreas: { type: 'bool', default: true },
  showUnknownHitAreas: { type: 'bool', default: true },
  showBlasts: { type: 'bool', default: true },
  showKicks: { type: 'bool', default: true },
  // Seconds
  strikeFade: { type: 'f32', label: 'strikeFade', default: 3, min: 0.5, max: 10, step: 0.5 },
} as const satisfies ParamSchema;

export type StrikeViewSettings = ParamValues<typeof STRIKE_VIEW_PARAMS>;

const CATEGORIES = {
  showSweeps: 'sweep',
  showHitAreas: 'hitArea',
  showUnknownHitAreas: 'hitAreaUnknown',
  showBlasts: 'blast',
  showKicks: 'kick',
} as const satisfies Partial<Record<keyof StrikeViewSettings, StrikeCategory>>;

export function hgrpStrikeView(world: World): StrikeViewSettings {
  const { hidden, fade } = hgrpStage.strikeView;
  const shown = (category: StrikeCategory) => !hidden.has(category);
  return {
    showStrikes: debugViewShown(world, 'strikeView'),
    showSweeps: shown('sweep'),
    showHitAreas: shown('hitArea'),
    showUnknownHitAreas: shown('hitAreaUnknown'),
    showBlasts: shown('blast'),
    showKicks: shown('kick'),
    strikeFade: fade,
  };
}

// The view is a debug view (DEBUG_VIEWS): registered while shown, removed with all it drew once not
export function setHGRPStrikeView<K extends keyof StrikeViewSettings>(
  world: World,
  name: K,
  value: StrikeViewSettings[K],
): void {
  const options = hgrpStage.strikeView;
  if (name === 'showStrikes') {
    if (value) showDebugView(world, 'strikeView', options);
    else hideDebugView(world, 'strikeView');
  } else if (name === 'strikeFade') {
    options.fade = value as number;
  } else {
    const category = CATEGORIES[name as keyof typeof CATEGORIES];
    if (value) options.hidden.delete(category);
    else options.hidden.add(category);
  }
}
