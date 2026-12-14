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
import { compileRules } from '@reaction/core/rules';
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
} as const satisfies ParamSchema;

export type AirSettings = ParamValues<typeof AIR_PARAMS>;

// The air waves the strikes throw: whether they are thrown (AirWaveSettingsComponent), and
// whether they, the blast waves the impacts set off and the vortices the blades shed are drawn
// (their debug views)
export const AIR_WAVE_PARAMS = {
  airWaves: { type: 'bool', default: false },
  showAirWaves: { type: 'bool', default: false },
  showBlastWaves: { type: 'bool', default: false },
  showVortices: { type: 'bool', default: false },
} as const satisfies ParamSchema;

export type AirWaveSettings = ParamValues<typeof AIR_WAVE_PARAMS>;

const AIR = 'hgrp:air';
const WORLD_ACTIONS = 'hgrp:worldActions';
// The settings outlive the air they build: it is built anew on every change
const settings: AirSettings = paramDefaults(AIR_PARAMS);

// The debug view each switch shows
const VIEWS = {
  showAirWaves: 'airWaves',
  showBlastWaves: 'blastWaves',
  showVortices: 'vortices',
} as const satisfies Record<Exclude<keyof AirWaveSettings, 'airWaves'>, DebugView>;

/** Whether the stage's strikes throw air waves, and what of them is drawn. */
export function hgrpAirWaves(world: World): AirWaveSettings {
  return {
    airWaves: airWaveSettings(world)?.thrown ?? false,
    showAirWaves: debugViewShown(world, VIEWS.showAirWaves),
    showBlastWaves: debugViewShown(world, VIEWS.showBlastWaves),
    showVortices: debugViewShown(world, VIEWS.showVortices),
  };
}

export function setHGRPAirWaves<K extends keyof AirWaveSettings>(
  world: World,
  name: K,
  value: AirWaveSettings[K],
): void {
  if (name === 'airWaves') {
    const settings = airWaveSettings(world);
    if (settings) settings.thrown = value;
    return;
  }
  const view: (typeof VIEWS)[keyof typeof VIEWS] = VIEWS[name as Exclude<K, 'airWaves'>];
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
  entity.addComponent(new AirWaveSettingsComponent(AIR_WAVE_PARAMS.airWaves.default));
  world.addEntity(entity);
}

function airWaveSettings(world: World): AirWaveSettingsComponent | undefined {
  return world
    .getEntitiesWithComponents([AirWaveSettingsComponent])[0]
    ?.tryGetComponent(AirWaveSettingsComponent);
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
  const { airCell: cellSize, airExtent, airHeight } = settings;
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
          atmosphere: {
            temperature: 293.15,
            pressure: Physics.const.STANDARD_PRESSURE,
            composition: { nitrogen: 0.79, oxygen: 0.21 },
          },
        });
        scene.airOnGpu = true;
        scene.airFollowsPlayer = true;
        scene.placement = { unit: hgrpStage.globalScale, offset: [0, hgrpStage.groundY, 0] };
        return scene;
      },
    }),
  );
}
