import { Button } from '@radix-ui/themes';
import { gpuTimingSettings, latestGPUTimings } from '@renderer/frame/gpuTimings';
import { PROCEDURAL_SHAPE_PARAMS } from '@renderer/material/procedural';
import { paramDefaults } from '@renderer/params/schema';
import { useEffect, useState } from 'react';
import {
  AIR_PARAMS,
  AIR_WAVE_PARAMS,
  type AirSettings,
  type AirWaveSettings,
  CLOUD_PARAMS,
  type CloudSettings,
} from '../../../stages/hgrp/air';
import {
  ATTRACTOR_PARAMS,
  type AttractorSettings,
  FIELD_VIEW_PARAMS,
  type FieldViewSettings,
} from '../../../stages/hgrp/attractors';
import { ENEMY_PARAMS, type EnemySettings } from '../../../stages/hgrp/enemies';
import { HGRP_FIRE_OPEN } from '../../../stages/hgrp/fire';
import { LAUNCHER_PARAMS, type LauncherSettings } from '../../../stages/hgrp/launchers';
import { LEAF_FALL_PARAMS, type LeafFallSettings } from '../../../stages/hgrp/leafFall';
import { LEAF_PALETTES } from '../../../stages/hgrp/proceduralLooks';
import {
  CUBE_PARAMS,
  type CubeSettings,
  FIRE_PARAMS,
  type FireSettings,
} from '../../../stages/hgrp/props';
import { STRIKE_VIEW_PARAMS, type StrikeViewSettings } from '../../../stages/hgrp/strikeView';
import {
  addAttractor,
  addCloud,
  addEnemy,
  enemies,
  enemyModels,
  onEnemiesChange,
  readEnemies,
  removeEnemies,
  addLauncher,
  launchers as launchersLaid,
  removeLaunchers,
  addCubes,
  addLeafPile,
  attractorCount,
  cubes,
  fieldViews,
  leafFall,
  leafFallStats,
  leafLook,
  leafPiles,
  lightFire,
  removeAttractors,
  removeClouds,
  removeCubes,
  removeLeafPiles,
  setCube,
  setFieldView,
  setLeafFall,
  setStageAir,
  setStageAirWaves,
  setStrikeView,
  stageAir,
  stageAirWaves,
  stageWeather,
  strikeView,
} from '../store';
import {
  LazyAccordion,
  PaletteStrip,
  type SectionDefinition,
  SelectField,
  SliderField,
  SwitchField,
} from '../../workbench/ControlFields';
import { ParamFields } from '../../workbench/ParamFields';
import { useText } from './hooks';
import { useMessages } from './messages';

// The leaf shape's parameters shown as its look: the palette is the leaf fall's choice
const LEAF_LOOK_FIELDS = Object.keys(PROCEDURAL_SHAPE_PARAMS.leaf).filter(
  (name) => name !== 'palette',
);

// Whether heaps of leaves can be dropped by hand: kept for trying the physics on, not offered
const LEAF_PILES_SHOWN: boolean = false;

export function PhysicsTab() {
  const t = useMessages().physics;
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  const weather = stageWeather();
  const fall = leafFall();
  const look = leafLook();
  const cube = cubes();
  // How many cubes one press adds or removes
  const [count, setCount] = useState(20);
  // What the next cloud is laid with
  const [cloud, setCloud] = useState<CloudSettings>(() => paramDefaults(CLOUD_PARAMS));
  // What the next fire is lit with
  const [fire, setFire] = useState<FireSettings>(() => paramDefaults(FIRE_PARAMS));
  const piles = leafPiles();
  // How many leaves one press lets down in a heap
  const [pileCount, setPileCount] = useState(300);
  const laid = attractorCount();
  // What the next attractor is laid with: one laid is its entity's to change
  const [attractor, setAttractor] = useState<AttractorSettings>(() =>
    paramDefaults(ATTRACTOR_PARAMS),
  );
  const launchers = launchersLaid();
  // What the next launcher is laid with: one laid is its entity's to change
  const [launcher, setLauncher] = useState<LauncherSettings>(() => paramDefaults(LAUNCHER_PARAMS));

  const sections: SectionDefinition[] = [
    {
      id: 'air',
      title: t.air,
      render: () => (
        <div className="hgrp-field-list">
          <ParamFields
            schema={AIR_PARAMS}
            values={stageAir()}
            labels={t}
            onChange={(name, value) => {
              setStageAir(name as keyof AirSettings, value as never);
              bump();
            }}
          />
          <ParamFields
            schema={AIR_WAVE_PARAMS}
            values={stageAirWaves()}
            labels={t}
            onChange={(name, value) => {
              setStageAirWaves(name as keyof AirWaveSettings, value as never);
              bump();
            }}
          />
        </div>
      ),
    },
    {
      id: 'clouds',
      title: t.clouds,
      render: () => (
        <div className="hgrp-field-list">
          <ParamFields
            schema={CLOUD_PARAMS}
            values={cloud}
            labels={t}
            onChange={(name, value) => setCloud((held) => ({ ...held, [name]: value }))}
          />
          <div className="hgrp-field-row">
            <Button size="1" variant="soft" onClick={() => void addCloud(cloud).then(bump)}>
              {t.addCloud}
            </Button>
            <Button
              size="1"
              variant="soft"
              color="red"
              disabled={!stageAir().airMomentum}
              onClick={() => removeClouds()}
            >
              {t.removeClouds}
            </Button>
          </div>
        </div>
      ),
    },
    ...(HGRP_FIRE_OPEN
      ? [
          {
            id: 'fire',
            title: t.fire,
            render: () => (
              <div className="hgrp-field-list">
                <ParamFields
                  schema={FIRE_PARAMS}
                  values={fire}
                  labels={t}
                  onChange={(name, value) => setFire((held) => ({ ...held, [name]: value }))}
                />
                <div className="hgrp-field-row">
                  <Button
                    size="1"
                    variant="soft"
                    color="orange"
                    disabled={!stageAir().airMomentum}
                    onClick={() => lightFire(fire)}
                  >
                    {t.lightFire}
                  </Button>
                </div>
              </div>
            ),
          },
        ]
      : []),
    {
      id: 'enemies',
      defaultOpen: true,
      title: t.enemies,
      render: () => <EnemyFields />,
    },
    {
      id: 'strikes',
      title: t.strikes,
      render: () => (
        <div className="hgrp-field-list">
          <ParamFields
            schema={STRIKE_VIEW_PARAMS}
            values={strikeView()}
            labels={t}
            onChange={(name, value) => {
              setStrikeView(name as keyof StrikeViewSettings, value as never);
              bump();
            }}
          />
        </div>
      ),
    },
    ...(cube
      ? [
          {
            id: 'cubes',
            title: t.cubes,
            render: () => (
              <div className="hgrp-field-list">
                <ParamFields
                  schema={CUBE_PARAMS}
                  values={cube}
                  labels={t}
                  onChange={(name, value) => {
                    setCube(name as keyof CubeSettings, value as never);
                    bump();
                  }}
                />
                <SliderField
                  label={t.cubeCount}
                  value={count}
                  min={1}
                  max={200}
                  step={1}
                  onChange={setCount}
                />
                <div className="hgrp-field-row">
                  <span className="hgrp-field-label">{t.cubesOut(cube.count, cube.capacity)}</span>
                </div>
                <div className="hgrp-field-row">
                  <Button
                    size="1"
                    variant="soft"
                    disabled={cube.count >= cube.capacity}
                    onClick={() => {
                      addCubes(count);
                      bump();
                    }}
                  >
                    {t.addCubes}
                  </Button>
                  <Button
                    size="1"
                    variant="soft"
                    disabled={cube.count === 0}
                    onClick={() => {
                      removeCubes(count);
                      bump();
                    }}
                  >
                    {t.removeCubes}
                  </Button>
                  <Button
                    size="1"
                    variant="soft"
                    color="red"
                    disabled={cube.count === 0}
                    onClick={() => {
                      removeCubes();
                      bump();
                    }}
                  >
                    {t.removeAllCubes}
                  </Button>
                </div>
              </div>
            ),
          },
        ]
      : []),
    ...(LEAF_PILES_SHOWN && piles
      ? [
          {
            id: 'leafPiles',
            title: t.leafPiles,
            render: () => (
              <div className="hgrp-field-list">
                <SliderField
                  label={t.leafPileCount}
                  value={pileCount}
                  min={20}
                  max={1000}
                  step={10}
                  onChange={setPileCount}
                />
                <div className="hgrp-field-row">
                  <span className="hgrp-field-label">
                    {t.leafPilesOut(piles.count, piles.capacity)}
                  </span>
                </div>
                <div className="hgrp-field-row">
                  <Button
                    size="1"
                    variant="soft"
                    disabled={piles.count >= piles.capacity}
                    onClick={() => {
                      addLeafPile(pileCount);
                      bump();
                    }}
                  >
                    {t.addLeafPile}
                  </Button>
                  <Button
                    size="1"
                    variant="soft"
                    color="red"
                    disabled={piles.count === 0}
                    onClick={() => {
                      removeLeafPiles();
                      bump();
                    }}
                  >
                    {t.removeLeafPiles}
                  </Button>
                </div>
              </div>
            ),
          },
        ]
      : []),
    ...(cube
      ? [
          {
            id: 'attractors',
            title: t.attractors,
            render: () => (
              <div className="hgrp-field-list">
                <ParamFields
                  schema={FIELD_VIEW_PARAMS}
                  values={fieldViews()}
                  labels={t}
                  onChange={(name, value) => {
                    setFieldView(name as keyof FieldViewSettings, value as boolean);
                    bump();
                  }}
                />
                <div className="hgrp-field-row">
                  <span className="hgrp-field-label">{t.attractorsNext}</span>
                </div>
                <ParamFields
                  schema={ATTRACTOR_PARAMS}
                  values={attractor}
                  labels={t}
                  onChange={(name, value) =>
                    setAttractor((settings) => ({ ...settings, [name]: value }))
                  }
                />
                <div className="hgrp-field-row">
                  <span className="hgrp-field-label">{t.attractorsOut(laid)}</span>
                </div>
                <div className="hgrp-field-row">
                  <Button
                    size="1"
                    variant="soft"
                    onClick={() => {
                      addAttractor(attractor);
                      bump();
                    }}
                  >
                    {t.addAttractor}
                  </Button>
                  <Button
                    size="1"
                    variant="soft"
                    disabled={laid === 0}
                    onClick={() => {
                      removeAttractors();
                      bump();
                    }}
                  >
                    {t.removeAttractor}
                  </Button>
                  <Button
                    size="1"
                    variant="soft"
                    color="red"
                    disabled={laid === 0}
                    onClick={() => {
                      removeAttractors(true);
                      bump();
                    }}
                  >
                    {t.removeAllAttractors}
                  </Button>
                </div>
              </div>
            ),
          },
          {
            id: 'launchers',
            title: t.launchers,
            render: () => (
              <div className="hgrp-field-list">
                <div className="hgrp-field-row">
                  <span className="hgrp-field-label">{t.launchersNext}</span>
                </div>
                <ParamFields
                  schema={LAUNCHER_PARAMS}
                  values={launcher}
                  labels={t}
                  onChange={(name, value) =>
                    setLauncher((settings) => ({ ...settings, [name]: value }))
                  }
                />
                <div className="hgrp-field-row">
                  <span className="hgrp-field-label">{t.attractorsOut(launchers)}</span>
                </div>
                <div className="hgrp-field-row">
                  <Button
                    size="1"
                    variant="soft"
                    onClick={() => {
                      addLauncher(launcher);
                      bump();
                    }}
                  >
                    {t.addAttractor}
                  </Button>
                  <Button
                    size="1"
                    variant="soft"
                    disabled={launchers === 0}
                    onClick={() => {
                      removeLaunchers();
                      bump();
                    }}
                  >
                    {t.removeAttractor}
                  </Button>
                  <Button
                    size="1"
                    variant="soft"
                    color="red"
                    disabled={launchers === 0}
                    onClick={() => {
                      removeLaunchers(true);
                      bump();
                    }}
                  >
                    {t.removeAllAttractors}
                  </Button>
                </div>
              </div>
            ),
          },
        ]
      : []),
    ...(weather && fall && look
      ? [
          {
            id: 'leafFall',
            defaultOpen: true,
            title: t.leafFall,
            render: () => (
              <div className="hgrp-field-list">
                <SwitchField
                  label={t.leavesFalling}
                  checked={weather.leavesFalling}
                  onCheckedChange={(v) => {
                    weather.leavesFalling = v;
                    bump();
                  }}
                />
                <ParamFields
                  schema={LEAF_FALL_PARAMS}
                  values={fall}
                  labels={t}
                  optionLabels={t.palettes}
                  onChange={(name, value) => {
                    setLeafFall(name as keyof LeafFallSettings, value as never);
                    bump();
                  }}
                />
                <PaletteStrip colors={LEAF_PALETTES[fall.palette]} />
                <LeafFallReadout />
              </div>
            ),
          },
          {
            id: 'leafLook',
            title: t.leafLook,
            render: () => (
              <div className="hgrp-field-list">
                <ParamFields
                  schema={PROCEDURAL_SHAPE_PARAMS.leaf}
                  values={look}
                  labels={t}
                  fields={LEAF_LOOK_FIELDS}
                  onChange={(name, value) => {
                    (look as Record<string, unknown>)[name] = value;
                    bump();
                  }}
                />
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <div className="hgrp-section-stack">
      <LazyAccordion sections={sections} />
    </div>
  );
}

// What the next enemy is put with: one about keeps its own. Enemies load, break and come back by
// themselves, so the fields follow the stage
function EnemyFields() {
  const t = useMessages().physics;
  const tx = useText();
  const [settings, setSettings] = useState<EnemySettings>(() => paramDefaults(ENEMY_PARAMS));
  const [chosen, setChosen] = useState<string>();
  const [held, setHeld] = useState(enemies);
  useEffect(() => {
    void readEnemies();
    return onEnemiesChange(() => setHeld(enemies()));
  }, []);
  const { models, first } = enemyModels();
  const model = chosen ?? first;
  return (
    <div className="hgrp-field-list">
      {model !== undefined && (
        <SelectField
          label={t.enemyModel}
          value={model}
          options={models.map(({ id, name, height }) => ({
            value: id,
            label: height === undefined ? tx(name) : `${tx(name)} · ${height.toFixed(1)} m`,
          }))}
          onValueChange={setChosen}
        />
      )}
      <ParamFields
        schema={ENEMY_PARAMS}
        values={settings}
        labels={t}
        onChange={(name, value) => setSettings((now) => ({ ...now, [name]: value }))}
      />
      <div className="hgrp-field-row">
        <span className="hgrp-field-label">{t.enemiesOut(held)}</span>
      </div>
      <div className="hgrp-field-row">
        <Button
          size="1"
          variant="soft"
          disabled={model === undefined}
          onClick={() => model !== undefined && addEnemy(model, settings)}
        >
          {t.addEnemy}
        </Button>
        <Button
          size="1"
          variant="soft"
          color="red"
          disabled={held.count === 0}
          onClick={() => removeEnemies()}
        >
          {t.removeEnemies}
        </Button>
      </div>
    </div>
  );
}

// Where the leaves are, what the physics costs and what the GPU's frame costs (its most
// expensive pass named), refreshed twice a second while shown; GPU timing runs meanwhile
function LeafFallReadout() {
  const t = useMessages().physics;
  const [stats, setStats] = useState(leafFallStats);
  const [gpu, setGPU] = useState(latestGPUTimings);
  useEffect(() => {
    const timing = gpuTimingSettings.enabled;
    gpuTimingSettings.enabled = true;
    const timer = setInterval(() => {
      setStats(leafFallStats());
      setGPU(latestGPUTimings());
    }, 500);
    return () => {
      clearInterval(timer);
      gpuTimingSettings.enabled = timing;
    };
  }, []);
  if (!stats) return null;
  const heaviest = gpu
    ? Object.entries(gpu.passes).reduce((a, b) => (b[1] > a[1] ? b : a), ['', 0])
    : undefined;
  return (
    <>
      <span className="hgrp-field-label-muted">{t.leafFallStats(stats)}</span>
      {gpu && heaviest && (
        <span className="hgrp-field-label-muted">
          {t.gpuStats(gpu.span, heaviest[0], heaviest[1])}
        </span>
      )}
    </>
  );
}
