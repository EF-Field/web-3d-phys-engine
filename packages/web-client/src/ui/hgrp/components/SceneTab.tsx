import { useState } from 'react';
import { HGRP_SCENERY, type HGRPSceneryId } from '../../../stages/hgrp/scenery';
import { getStageDebugOptions, hgrpStage, selectScenery, setStageGlobalScale } from '../store';
import { getWorkbenchWorld } from '../../workbench/world';
import {
  LazyAccordion,
  SectionDefinition,
  SelectField,
  SliderField,
  SwitchField,
} from './ControlFields';
import { useScenery, useText } from './hooks';
import { useMessages } from './messages';
import { WeatherFields } from './WeatherFields';
import { BackdropFields, EnvironmentFields } from '../../workbench/sceneFields';

function SceneryFields() {
  const t = useMessages().scene;
  const selected = useScenery((state) => state.selected);
  const loading = useScenery((state) => state.loading);
  const scenes = useScenery((state) => state.scenes);
  const variant = useScenery((state) => state.variant);
  const variants = useScenery((state) => state.variants);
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
      {variants.length > 0 && (
        <SelectField
          label={t.setVariant}
          value={variant ?? variants[0]}
          options={variants.map((value) => ({ value, label: t.setVariantName(value) }))}
          onValueChange={(value) => {
            const world = getWorkbenchWorld();
            if (world) void selectScenery(world, selected, value);
          }}
        />
      )}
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
  const { hgrpEnvironment, hdris, selectHGRPEnvironment, setHGRPSky } = opts;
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
        <EnvironmentFields onChange={bump}>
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
        </EnvironmentFields>
      ),
    },
    {
      id: 'backdrop',
      title: t.backdrop,
      render: () => <BackdropFields onChange={bump} />,
    },
  ];

  return <LazyAccordion sections={sections} />;
}
