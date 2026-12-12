import { Physics } from '@physics';
import { AirFlowComponent } from '@ecs/components/physics/AirFlowComponent';
import { WorldActionsComponent } from '@ecs/components/physics/WorldActionsComponent';
import { debugViewShown, hideDebugView, showDebugView } from '@ecs/systems/debug/bundle';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { createAirGrid, WINDOW_ABSORB } from '@reaction/air/air';
import { STANDARD_CONTENT } from '@reaction/content/standard';
import { createAir } from '@reaction/core/medium';
import { compileRules } from '@reaction/core/rules';
import { reactionSystems } from '@reaction/ecs/bundle';
import { airSimulation, ReactionMediumComponent } from '@reaction/ecs/ReactionMediumComponent';
import { type ParamSchema, type ParamValues, paramDefaults } from '@renderer/params/schema';
import { hgrpStage } from './characters';

// The stage's air as cells that carry momentum: what the characters' moves and casts do to the
// world (WorldActionsComponent: a blade's sweep, a landing, a skill's magic) moves it, and the
// loose props feel its flow. Off, the props take what the casts do and the wakes alone.
export const AIR_PARAMS = {
  airMomentum: { type: 'bool', default: false },
  // Metres: a cell's edge, the grid's side along the ground (laid around the stage's middle, then
  // kept around the controlled character) and its height
  airCell: { type: 'f32', default: 0.25, min: 0.1, max: 0.5, step: 0.05, commit: 'release' },
  airExtent: { type: 'f32', default: 18, min: 4, max: 24, step: 1, commit: 'release' },
  airHeight: { type: 'f32', default: 2, min: 2, max: 6, step: 0.5, commit: 'release' },
} as const satisfies ParamSchema;

export type AirSettings = ParamValues<typeof AIR_PARAMS>;

// What of the air is shown: the air waves the strikes throw
export const AIR_VIEW_PARAMS = {
  showAirWaves: { type: 'bool', default: false },
} as const satisfies ParamSchema;

export type AirViewSettings = ParamValues<typeof AIR_VIEW_PARAMS>;

const AIR = 'hgrp:air';
const WORLD_ACTIONS = 'hgrp:worldActions';
// The settings outlive the air they build: it is built anew on every change
const settings: AirSettings = paramDefaults(AIR_PARAMS);

/** What of the air the stage shows. */
export function hgrpAirView(world: World): AirViewSettings {
  return { showAirWaves: debugViewShown(world, 'airWaves') };
}

export function setHGRPAirView<K extends keyof AirViewSettings>(
  world: World,
  name: K,
  value: AirViewSettings[K],
): void {
  if (name !== 'showAirWaves') return;
  if (value) showDebugView(world, 'airWaves');
  else hideDebugView(world, 'airWaves');
}

function airOf(world: World): Entity | undefined {
  return world
    .getEntitiesWithComponents([ReactionMediumComponent])
    .find((entity) => entity.getLabel() === AIR);
}

/** The scene's record of what the characters' casts and moves do to the world, air or not. */
export function installHGRPWorldActions(world: World): void {
  const actions = new WorldActionsComponent();
  actions.unit = hgrpStage.globalScale;
  const entity = world.createEntity('object');
  entity.setLabel(WORLD_ACTIONS);
  entity.addComponent(actions);
  world.addEntity(entity);
}

export function hgrpAir(): AirSettings {
  return { ...settings };
}

/** Changes a setting of the stage's air and builds the air anew by them. */
export function setHGRPAir<K extends keyof AirSettings>(
  world: World,
  name: K,
  value: AirSettings[K],
): void {
  settings[name] = value;
  const old = airOf(world);
  if (old) world.removeEntity(old);
  if (!settings.airMomentum) return;
  world.addSystems(reactionSystems());
  const rules = compileRules(STANDARD_CONTENT);
  const { airCell: cellSize, airExtent, airHeight } = settings;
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
  const entity = world.createEntity('object');
  entity.setLabel(AIR);
  entity.addComponent(scene);
  entity.addComponent(new AirFlowComponent());
  entity.addComponent(airSimulation(scene));
  world.addEntity(entity);
}
