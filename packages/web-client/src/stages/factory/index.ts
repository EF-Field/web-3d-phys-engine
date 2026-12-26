import { FactoryComponent } from '@ecs/components/factory/FactoryComponent';
import { InstanceRenderComponent } from '@ecs/components/rendering/InstanceRenderComponent';
import type { World } from '@ecs/core/ecs/World';
import { factorySystems } from '@ecs/systems/factory/bundle';
import { connectPorts, FactoryWorld, type PlacedPort } from '@factory/index';
import { loadHGRPFactory } from '@hgrp/prefabs/factory';
import { sceneSettings } from '@renderer/webGPU/renderer/sceneSettings';
import type { CameraConfig, StageSetup } from '../../app/boot';
import { openBuildHGRPAssets } from '../../app/hgrpAssetSet';
import type { PackSourcePool } from '../../app/buildPackServices';
import { applyFloorSettings, floorSettings } from '../backdrop';
import { installFactoryInput } from './interaction';
import { FactorySession } from './session';

// The factory stage (`?stage=factory`): the factory buildings of the asset set on a grid, with
// the simulation running. Nothing of the characters is loaded.

export const FACTORY_CAMERA: CameraConfig = {
  target: [12, 0, 2],
  distance: 40,
  elevationDegrees: 55,
  maxDistance: 300,
};

const TICK_MS = 50;

// The UI mount is handed in, so an entry decides whether React is bundled
export type FactoryUIMount = (session: FactorySession) => () => void;

export async function createFactoryStage(
  world: World,
  mountUI: FactoryUIMount,
  workers: PackSourcePool,
): Promise<StageSetup> {
  showFactoryGround();
  world.addSystems(factorySystems());
  const session = new FactorySession();
  mountUI(session);
  return {
    ownsUI: true,
    started: () => {
      installFactoryInput(world, session);
      loadFactory(world, session, workers).catch((error) => {
        console.error('[factory] the factory did not load', error);
        session.fail(error);
      });
    },
  };
}

// A wide, bright ground with no rim fade, its checker cells the grid's cells (centred on whole
// coordinates). The factory's ground is y = 0, where the belts lie as flat quads: the floor sits
// just under it so the two never fight for depth
function showFactoryGround(): void {
  sceneSettings.clearColor = [0.3, 0.32, 0.35];
  Object.assign(floorSettings, {
    mode: 'checker',
    colorA: [0.2, 0.2, 0.21],
    colorB: [0.185, 0.185, 0.195],
    cellSize: 1,
    offset: [0.5, 0.5],
    height: -0.1,
    size: 2000,
    fadeStart: 1e6,
    fadeEnd: 2e6,
  } satisfies Partial<typeof floorSettings>);
  applyFloorSettings();
}

async function loadFactory(
  world: World,
  session: FactorySession,
  workers: PackSourcePool,
): Promise<void> {
  const assets = await openBuildHGRPAssets(workers);
  const { catalog, rules, visuals } = await loadHGRPFactory(assets);
  const factory = new FactoryWorld(rules, { tickMs: TICK_MS });
  if (!session.loadSaved(factory)) layStarterLine(factory);

  const entity = world.createEntity('object');
  entity.setLabel('factory');
  const component = world.createComponent<FactoryComponent, typeof FactoryComponent>(
    FactoryComponent,
    { factory, visuals },
  );
  entity.addComponent(component);
  entity.addComponent(world.createComponent(InstanceRenderComponent, {}));
  world.addEntity(entity);
  session.attach(component, catalog, assets, layStarterLine);
}

// The protocol core handing ore to a furnace that fills a storage box, a miner beside them
// filling the depot
const STARTER = { hub: 'sp_hub_1', miner: 'miner_1', furnace: 'furnance_1' } as const;

function layStarterLine(factory: FactoryWorld): void {
  const { layout, rules } = factory;
  const miner = rules.buildings.get(STARTER.miner);
  const store = [...rules.buildings.values()].find((def) => def.role?.kind === 'storage');
  if (
    !miner ||
    miner.role?.kind !== 'miner' ||
    !store ||
    ![STARTER.hub, STARTER.furnace].every((id) => rules.buildings.has(id))
  ) {
    console.warn('[factory] the starter line needs a core, a miner, a furnace and a store');
    return;
  }
  const hubHandle = layout.place(STARTER.hub, { x: -12, z: -4 }, 2);
  layout.setOutputItem(hubHandle, 0, miner.role.yields[0].item);
  layout.place(miner.id, { x: 0, z: 8 }, 0);
  const furnaceHandle = layout.place(STARTER.furnace, { x: 10, z: -1 }, 1);
  const storeHandle = layout.place(store.id, { x: 22, z: 0 }, 1);

  const building = (handle: number) => layout.buildings.get(handle)!;
  connect(
    factory,
    layout.outputPorts(building(hubHandle))[0],
    layout.inputPorts(building(furnaceHandle))[1],
  );
  connect(
    factory,
    layout.outputPorts(building(furnaceHandle))[1],
    layout.inputPorts(building(storeHandle))[0],
  );
}

function connect(factory: FactoryWorld, from: PlacedPort, to: PlacedPort): void {
  if (!connectPorts(factory.layout, from, to)) {
    console.warn(`[factory] no belt from ${from.building.def.id} to ${to.building.def.id}`);
  }
}
