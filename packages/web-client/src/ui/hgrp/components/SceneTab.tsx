import {
  ATMOSPHERE_PARAMS,
  CLOUD_PARAMS,
  type EnvironmentSource,
} from '@renderer/webGPU/renderer/sceneEnvironment';
import { useState } from 'react';
import { FLOOR_PARAMS, floorFields } from '../../../stages/backdrop';
import { HGRP_SCENERY, type HGRPSceneryId } from '../../../stages/hgrp/scenery';
import {
  getStageDebugOptions,
  getWorkbenchWorld,
  hgrpStage,
  selectScenery,
  setStageGlobalScale,
} from '../store';
import {
  ColorField,
  LazyAccordion,
  SectionDefinition,
  SelectField,
  SliderField,
  SwitchField,
} from './ControlFields';
import { useScenery, useText } from './hooks';
import { useMessages } from './messages';
import { ParamFields } from './ParamFields';
import { WeatherFields } from './WeatherFields';

function SceneryFields() {
  const t = useMessages().scene;
  const selected = useScenery((state) => state.selected);
  const loading = useScenery((state) => state.loading);
  const scenes = useScenery((state) => state.scenes);
  const options: { id: HGRPSceneryId | 'none'; label: string }[] = [
    { id: 'none', label: t.sets.none },
    ...HGRP_SCENERY.map((entry) => ({ id: entry.id, label: t.sets[entry.id] })),
    ...scenes.map((entry) => ({ id: entry.id, label: entry.name })),
  ];

  return (
    <>
      <SelectField
        label={t.set}
        value={selected}
        options={options.map(({ id, label }) => ({
          value: id,
          label: loading === id ? t.setLoading(label) : label,
        }))}
        onValueChange={(value) => {
          const world = getWorkbenchWorld();
          if (world) void selectScenery(world, value as HGRPSceneryId | 'none');
        }}
      />
    </>
  );
}

/** What is around the characters: the set, the sky and its light, the weather, the backdrop. */
export function SceneTab() {
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  const m = useMessages();
  const t = m.stage;
  const tx = useText();
  const opts = getStageDebugOptions();
  const {
    sceneSettings,
    sceneEnvironment,
    hgrpEnvironment,
    hdris,
    selectHGRPEnvironment,
    setHGRPSky,
    floorSettings,
    applyFloorSettings,
  } = opts;
  const weather = opts.weather();
  const wind = opts.wind();

  const sections: SectionDefinition[] = [
    {
      id: 'scenery',
      title: m.scene.scenery,
      defaultOpen: true,
      render: () => (
        <div className="hgrp-field-list">
          <SceneryFields />
          <SliderField
            label={t.globalScale}
            value={hgrpStage.globalScale}
            min={0.1}
            max={20}
            step={0.1}
            onChange={(value) => {
              setStageGlobalScale(value);
              bump();
            }}
          />
        </div>
      ),
    },
    ...(weather
      ? [
          {
            id: 'weather',
            title: t.weather,
            badge: weather.preview
              ? t.weatherBadges.preview
              : weather.raining
                ? t.weatherBadges.raining
                : weather.snowing
                  ? t.weatherBadges.snowing
                  : undefined,
            render: () => <WeatherFields weather={weather} wind={wind} onChange={bump} />,
          },
        ]
      : []),
    {
      id: 'environment',
      title: t.environment,
      render: () => (
        <div className="hgrp-field-list">
          <SelectField
            label={t.source}
            value={sceneEnvironment.source}
            options={[
              { value: 'hdri', label: t.sources.hdri },
              { value: 'procedural', label: t.sources.procedural },
            ]}
            onValueChange={(value) => {
              sceneEnvironment.source = value as EnvironmentSource;
              bump();
            }}
          />
          {sceneEnvironment.source === 'procedural' && (
            <ParamFields
              schema={ATMOSPHERE_PARAMS}
              values={sceneEnvironment.atmosphere}
              labels={t.atmosphereFields}
              onChange={(name, value) => {
                (sceneEnvironment.atmosphere as Record<string, unknown>)[name] = value;
                bump();
              }}
            />
          )}
          {sceneEnvironment.source === 'procedural' && (
            <ParamFields
              schema={CLOUD_PARAMS}
              values={sceneEnvironment.clouds}
              labels={t.cloudFields}
              onChange={(name, value) => {
                (sceneEnvironment.clouds as Record<string, unknown>)[name] = value;
                bump();
              }}
            />
          )}
          <SelectField
            label={t.hdri}
            value={hgrpEnvironment.hdri}
            options={hdris.map((hdri) => ({
              value: hdri.id,
              label:
                hgrpEnvironment.loading === hdri.id
                  ? t.hdriLoading(tx(hdri.label))
                  : tx(hdri.label),
            }))}
            onValueChange={(value) => {
              const done = selectHGRPEnvironment(value as typeof hgrpEnvironment.hdri);
              bump();
              void done.then(bump);
            }}
          />
          <SwitchField
            label={t.sky}
            checked={hgrpEnvironment.sky}
            onCheckedChange={(v) => {
              setHGRPSky({ sky: v });
              bump();
            }}
          />
          <SliderField
            label={t.rotation}
            value={sceneEnvironment.yaw}
            min={-180}
            max={180}
            step={1}
            onChange={(v) => {
              sceneEnvironment.yaw = v;
              bump();
            }}
          />
        </div>
      ),
    },
    {
      id: 'backdrop',
      title: t.backdrop,
      render: () => (
        <div className="hgrp-field-list">
          <ColorField
            label={t.background}
            value={sceneSettings.clearColor}
            onChange={(next) => {
              sceneSettings.clearColor = [next[0], next[1], next[2]];
              applyFloorSettings();
              bump();
            }}
          />
          <ParamFields
            schema={FLOOR_PARAMS}
            values={floorSettings}
            labels={{
              ...t,
              floorColorA: floorSettings.mode === 'checker' ? t.floorColorA : t.floorColor,
            }}
            optionLabels={t.floorModes}
            fields={floorFields(floorSettings.mode)}
            onChange={(name, value) => {
              (floorSettings as Record<string, unknown>)[name] = value;
              applyFloorSettings();
              bump();
            }}
          />
        </div>
      ),
    },
  ];

  return <LazyAccordion sections={sections} />;
}
