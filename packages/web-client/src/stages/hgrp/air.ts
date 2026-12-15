import { Physics } from '@physics';
import { AirWaveSettingsComponent } from '@ecs/components/physics/AirWaveSettingsComponent';
import { SimplePhysicsComponent } from '@ecs/components/physics/SimplePhysicsComponent';
import { WorldActionsComponent } from '@ecs/components/physics/WorldActionsComponent';
import { HGRP_SIMPLE_PHYSICS } from '@hgrp/physique/physique';
import {
  type DebugView,
  debugViewShown,
  hideDebugView,
  showDebugView,
} from '@ecs/systems/debug/bundle';
import type { World } from '@ecs/core/ecs/World';
import { createAirGrid, WINDOW_ABSORB } from '@reaction/air/air';
import { STANDARD_CONTENT } from '@reaction/content/standard';
import { createAir } from '@reaction/core/medium';
import { compileRules, type Rules } from '@reaction/core/rules';
import { vaporPressure } from '@reaction/core/vapor';
import { SIMULATED_PHYSICS, simulatedPhysicsSystems } from '@reaction/ecs/bundle';
import { ReactionMediumComponent } from '@reaction/ecs/ReactionMediumComponent';
import { type ParamSchema, type ParamValues, paramDefaults } from '@renderer/params/schema';
import { hgrpStage } from './characters';

// The stage's physics level: on, the air is cells that carry momentum (simulatedPhysicsSystems),
// what the characters' moves and casts do to the world (WorldActionsComponent: a blade's sweep,
// a landing, a skill's magic) moves it, and the loose props within its grid are worked out at the
// simulated level. Off, the bundle is not loaded and everything is simple.
export const AIR_PARAMS = {
  airMomentum: { type: 'bool', default: false },
  // Metres: a cell's edge, the grid's side along the ground (laid around the stage's middle, then
  // kept around the controlled character) and its height
  airCell: { type: 'f32', default: 0.25, min: 0.1, max: 0.5, step: 0.05, commit: 'release' },
  airExtent: { type: 'f32', default: 18, min: 4, max: 24, step: 1, commit: 'release' },
  airHeight: { type: 'f32', default: 2, min: 2, max: 6, step: 0.5, commit: 'release' },
  // g/m³ of fog droplets the atmosphere holds (thin fog 0.05, thick 0.5): its water past
  // saturation, condensed in every cell and blown in by the wind; the air carries, warms off
  // and settles it as it does any droplets
  airFog: { type: 'f32', default: 0, min: 0, max: 0.5, step: 0.01, commit: 'release' },
} as const satisfies ParamSchema;

export type AirSettings = ParamValues<typeof AIR_PARAMS>;

// Whether the waves the impacts set off through the ground and the air and the vortices the blades shed are drawn (their
// debug views). The stage's strikes throw no air blades (AirWaveSettingsComponent): their sweeps
// do not yet reach where the weapon is seen to strike, and a blade thrown off them flies wrong
export const AIR_WAVE_PARAMS = {
  showWaves: { type: 'bool', default: false },
  showVortices: { type: 'bool', default: false },
} as const satisfies ParamSchema;

export type AirWaveSettings = ParamValues<typeof AIR_WAVE_PARAMS>;

const AIR = 'hgrp:air';
// K: the stage's air
const TEMPERATURE = 293.15;
const WORLD_ACTIONS = 'hgrp:worldActions';
// The settings outlive the air they build: it is built anew on every change
const settings: AirSettings = paramDefaults(AIR_PARAMS);

// The debug view each switch shows
const VIEWS = {
  showWaves: 'waves',
  showVortices: 'vortices',
} as const satisfies Record<keyof AirWaveSettings, DebugView>;

/** What of the air the strikes stir is drawn. */
export function hgrpAirWaves(world: World): AirWaveSettings {
  return {
    showWaves: debugViewShown(world, VIEWS.showWaves),
    showVortices: debugViewShown(world, VIEWS.showVortices),
  };
}

export function setHGRPAirWaves<K extends keyof AirWaveSettings>(
  world: World,
  name: K,
  value: AirWaveSettings[K],
): void {
  const view: (typeof VIEWS)[keyof typeof VIEWS] = VIEWS[name];
  if (value) showDebugView(world, view);
  else hideDebugView(world, view);
}

/**
 * The scene's record of what the characters' casts and moves do to the world, air or not, and
 * the set's simple physics.
 */
export function installHGRPWorldActions(world: World): void {
  const actions = new WorldActionsComponent();
  actions.unit = hgrpStage.globalScale;
  const entity = world.createEntity('object');
  entity.setLabel(WORLD_ACTIONS);
  entity.addComponent(actions);
  entity.addComponent(new SimplePhysicsComponent(HGRP_SIMPLE_PHYSICS));
  entity.addComponent(new AirWaveSettingsComponent(false));
  world.addEntity(entity);
}

// The relative humidity of an atmosphere that holds `fog` kg/m³ of droplets. The latent heat of
// the droplets warms the air as they form and lifts its saturation, which takes back more than
// half the water past it, so the share is found on one cell of such air: the droplets grow
// nearly in proportion to the water past saturation
function fogHumidity(rules: Rules, fog: number): number {
  const water = rules.substance('water');
  const saturation =
    (vaporPressure(water, TEMPERATURE, Physics.const.STANDARD_PRESSURE) *
      water.def.thermo.molarMass!) /
    (Physics.const.GAS_CONSTANT * TEMPERATURE);
  const trial = 1 + fog / saturation;
  const cell = createAirGrid(rules, {
    size: [1, 1, 1],
    cellSize: 1,
    atmosphere: atmosphere(trial),
  });
  const drops = cell.condensed[water.index];
  return drops > 0 ? 1 + ((trial - 1) * fog) / drops : trial;
}

function atmosphere(humidity: number | undefined) {
  return {
    temperature: TEMPERATURE,
    pressure: Physics.const.STANDARD_PRESSURE,
    composition: { nitrogen: 0.79, oxygen: 0.21 },
    humidity: humidity === undefined ? undefined : { water: humidity },
  };
}

export function hgrpAir(): AirSettings {
  return { ...settings };
}

/**
 * Changes a setting of the stage's air and loads the simulated physics anew by them, or unloads
 * it when it is off.
 */
export function setHGRPAir<K extends keyof AirSettings>(
  world: World,
  name: K,
  value: AirSettings[K],
): void {
  settings[name] = value;
  world.removeSystems(SIMULATED_PHYSICS);
  if (!settings.airMomentum) return;
  const { airCell: cellSize, airExtent, airHeight, airFog } = settings;
  void world.addSystems(
    simulatedPhysicsSystems({
      label: AIR,
      air: () => {
        const rules = compileRules(STANDARD_CONTENT);
        const side = Math.max(1, Math.round(airExtent / cellSize));
        const scene = new ReactionMediumComponent({
          rules,
          medium: createAir(rules.substances.length),
        });
        scene.air = createAirGrid(rules, {
          size: [side, Math.max(1, Math.round(airHeight / cellSize)), side],
          cellSize,
          origin: [(-side * cellSize) / 2, 0, (-side * cellSize) / 2],
          open: { sides: true, top: true },
          absorb: WINDOW_ABSORB,
          atmosphere: atmosphere(airFog > 0 ? fogHumidity(rules, airFog / 1000) : undefined),
        });
        scene.airOnGpu = true;
        scene.airFollowsPlayer = true;
        scene.placement = { unit: hgrpStage.globalScale, offset: [0, hgrpStage.groundY, 0] };
        return scene;
      },
    }),
  );
}
