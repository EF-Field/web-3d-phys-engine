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
import { layCloud } from '@reaction/air/cloud';
import { STANDARD_CONTENT } from '@reaction/content/standard';
import { createAir } from '@reaction/core/medium';
import { compileRules, type Rules } from '@reaction/core/rules';
import { vaporPressure } from '@reaction/core/vapor';
import { SIMULATED_PHYSICS, simulatedPhysicsSystems } from '@reaction/ecs/bundle';
import { ReactionMediumComponent } from '@reaction/ecs/ReactionMediumComponent';
import { RemoteReactions } from '@reaction/world/remote';
import { pooledReactions } from '@reaction/world/service';
import { type ParamSchema, type ParamValues, paramDefaults } from '@renderer/params/schema';
import { Game } from '../../game/Game';
import { hgrpStage } from './characters';
import { hgrpFocus, hgrpGroundUnder } from './props';

// The stage's physics level: on, the air is cells that carry momentum (simulatedPhysicsSystems),
// what the characters' moves and casts do to the world (WorldActionsComponent: a blade's sweep,
// a landing, a skill's magic) moves it, and the loose props within its grid are worked out at the
// simulated level, and what heat reaches within it burns. Off, the bundle is not loaded and
// everything is simple: momentum alone, nothing reacts.
export const AIR_PARAMS = {
  airMomentum: { type: 'bool', default: false },
  // Metres: a cell's edge, the grid's side along the ground (laid around the controlled character
  // or the camera's target, and kept around the character) and its height
  airCell: { type: 'f32', default: 0.25, min: 0.1, max: 0.5, step: 0.05, commit: 'release' },
  airExtent: { type: 'f32', default: 18, min: 4, max: 24, step: 1, commit: 'release' },
  airHeight: { type: 'f32', default: 2, min: 2, max: 6, step: 0.5, commit: 'release' },
  // g/m³ of fog droplets the atmosphere holds (thin fog 0.05, thick 0.5): its water past
  // saturation, condensed in every cell and blown in by the wind; the air carries, warms off
  // and settles it as it does any droplets
  airFog: { type: 'f32', default: 0, min: 0, max: 0.5, step: 0.01, commit: 'release' },
} as const satisfies ParamSchema;

export type AirSettings = ParamValues<typeof AIR_PARAMS>;

/** What the next cloud is laid with. */
export const CLOUD_PARAMS = {
  // Metres across; it stands a little over half as high
  cloudWidth: { type: 'f32', default: 2.4, min: 1, max: 6, step: 0.1 },
  // g/m³ of droplets: a cumulus holds about 1, and one of a few metres needs more to be opaque
  cloudWater: { type: 'f32', default: 15, min: 1, max: 30, step: 0.5 },
  // g/m³ it is heavier than the air around: what it settles onto the ground by
  cloudWeight: { type: 'f32', default: 0.3, min: -5, max: 10, step: 0.1 },
} as const satisfies ParamSchema;

export type CloudSettings = ParamValues<typeof CLOUD_PARAMS>;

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
  const entity = world.createEntity('object');
  entity.setLabel(WORLD_ACTIONS);
  entity.addComponent(world.createComponent(WorldActionsComponent, undefined));
  entity.getComponent<WorldActionsComponent>(WorldActionsComponent.componentName).unit =
    hgrpStage.globalScale;
  entity.addComponent(world.createComponent(SimplePhysicsComponent, HGRP_SIMPLE_PHYSICS));
  entity.addComponent(world.createComponent(AirWaveSettingsComponent, false));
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

// At saturation a cloud laid in it lasts
function atmosphere(humidity: number) {
  return {
    temperature: TEMPERATURE,
    pressure: Physics.const.STANDARD_PRESSURE,
    composition: { nitrogen: 0.79, oxygen: 0.21 },
    humidity: { water: humidity },
  };
}

export function hgrpAir(): AirSettings {
  return { ...settings };
}

/**
 * Lays a cloud on the ground at the controlled character (the camera's target without one),
 * loading the simulated physics first when it is off: the cloud is droplets in the air's cells,
 * which the flow carries. Whether any of it lay within the air's grid.
 */
export async function addHGRPCloud(world: World, cloud: CloudSettings): Promise<boolean> {
  if (!settings.airMomentum) await setHGRPAir(world, 'airMomentum', true);
  const scene = world
    .getEntitiesWithComponents([ReactionMediumComponent])[0]
    ?.tryGetComponent(ReactionMediumComponent);
  if (!scene?.air) return false;
  const { unit, offset } = scene.placement;
  const ground = hgrpGroundUnder(world, hgrpFocus(world), unit);
  const base: [number, number, number] = [
    (ground[0] - offset[0]) / unit,
    (ground[1] - offset[1]) / unit,
    (ground[2] - offset[2]) / unit,
  ];
  const laid = layCloud(scene.rules, scene.air, {
    puffs: cloudPuffs(base, cloud.cloudWidth),
    water: cloud.cloudWater / 1000,
    weight: cloud.cloudWeight / 1000,
  });
  return laid > 0;
}

/** Takes every cloud away: the stage's air starts over. */
export function removeHGRPClouds(world: World): void {
  if (settings.airMomentum) void setHGRPAir(world, 'airMomentum', true);
}

// A heap of balls `width` metres across on a flat base over `at`: a big one in the middle and
// smaller ones around it, no two clouds alike
function cloudPuffs(at: [number, number, number], width: number) {
  const around = 7;
  const turn = Math.random() * 2 * Math.PI;
  const puffs = [
    { center: [at[0], at[1] + 0.3 * width, at[2]] as typeof at, radius: 0.28 * width },
  ];
  for (let i = 0; i < around; i++) {
    const angle = turn + ((i + 0.5 * Math.random()) * 2 * Math.PI) / around;
    const radius = width * (0.14 + 0.08 * Math.random());
    const out = 0.5 * width - radius;
    puffs.push({
      center: [
        at[0] + out * Math.cos(angle),
        at[1] + radius * (0.9 + 0.5 * Math.random()),
        at[2] + out * Math.sin(angle),
      ],
      radius,
    });
  }
  return puffs;
}

/**
 * Changes a setting of the stage's air and loads the simulated physics anew by them, or unloads
 * it when it is off; resolves once it runs.
 */
export function setHGRPAir<K extends keyof AirSettings>(
  world: World,
  name: K,
  value: AirSettings[K],
): Promise<void> {
  settings[name] = value;
  world.removeSystems(SIMULATED_PHYSICS);
  if (!settings.airMomentum) return Promise.resolve();
  const { airCell: cellSize, airExtent, airHeight, airFog } = settings;
  return world.addSystems(
    simulatedPhysicsSystems({
      label: AIR,
      air: () => {
        const rules = compileRules(STANDARD_CONTENT);
        const side = Math.max(1, Math.round(airExtent / cellSize));
        const scene = new ReactionMediumComponent({
          rules,
          medium: createAir(rules.substances.length),
        });
        const focus = hgrpFocus(world);
        const corner = (k: 0 | 2) =>
          (Math.round(focus[k] / hgrpStage.globalScale / cellSize) - side / 2) * cellSize;
        scene.air = createAirGrid(rules, {
          size: [side, Math.max(1, Math.round(airHeight / cellSize)), side],
          cellSize,
          origin: [corner(0), 0, corner(2)],
          open: { sides: true, top: true },
          absorb: WINDOW_ABSORB,
          // The reactions read the cells from their worker
          shared: true,
          atmosphere: atmosphere(airFog > 0 ? fogHumidity(rules, airFog / 1000) : 1),
        });
        scene.airOnGpu = true;
        scene.reactions = new RemoteReactions(pooledReactions(Game.getInstance().workers));
        scene.airFollowsPlayer = true;
        scene.placement = { unit: hgrpStage.globalScale, offset: [0, hgrpStage.groundY, 0] };
        return scene;
      },
    }),
  );
}
