import { Button, Dialog, Flex, TextField } from '@radix-ui/themes';
import {
  ATMOSPHERE_PARAMS,
  CLOUD_PARAMS,
  type EnvironmentSource,
} from '@renderer/webGPU/renderer/sceneEnvironment';
import { Download, Save, Trash2, Upload } from 'lucide-react';
import { useState } from 'react';
import {
  deleteSavedLook,
  exportCurrentLook,
  getStageDebugOptions,
  hgrpStage,
  importLookFile,
  saveCurrentLook,
  selectLookPreset,
  setStageGlobalScale,
} from '../store';
import {
  ColorField,
  LazyAccordion,
  SectionDefinition,
  SelectField,
  SliderField,
  SwitchField,
  Vec3Field,
} from './ControlFields';
import { DebugViewFields } from './DebugViewFields';
import { FLOOR_PARAMS, floorFields } from '../../../stages/backdrop';
import { ParamFields } from './ParamFields';
import { WeatherFields } from './WeatherFields';
import { useMessages } from './messages';
import { useText, useWorkbench } from './hooks';

export function StageTab() {
  const looks = useWorkbench((state) => state.looks);
  const activeLookId = useWorkbench((state) => state.activeLookId);
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const m = useMessages();
  const t = m.stage;
  const tx = useText();
  const [lookName, setLookName] = useState(t.defaultLookName);

  const opts = getStageDebugOptions();
  const {
    sceneSettings,
    sceneEnvironment,
    hgrpEnvironment,
    hdris,
    selectHGRPEnvironment,
    setHGRPSky,
    bloomSettings,
    tonemapSettings,
    taaSettings,
    sharpenSettings,
    hgrpRenderSettings,
    hgrpLightRig,
    loadedLightCount,
    lightPages,
    setHGRPLightPage,
    floorSettings,
    applyFloorSettings,
    activeSceneLightCount,
  } = opts;
  const weather = opts.weather();
  const wind = opts.wind();
  const currentLook = looks.find((entry) => entry.id === activeLookId);
  const canDelete = Boolean(currentLook && !currentLook.builtin);

  const sections: SectionDefinition[] = [
    {
      id: 'look',
      title: t.looks,
      defaultOpen: true,
      render: () => (
        <div className="hgrp-field-list">
          <SelectField
            label={t.preset}
            value={activeLookId}
            options={looks.map((preset) => ({
              value: preset.id,
              label: preset.builtin ? tx(preset.label) : m.common.savedLook(tx(preset.label)),
            }))}
            onValueChange={(id) => {
              selectLookPreset(id);
              bump();
            }}
          />
          <div className="hgrp-action-grid">
            <Button size="1" variant="soft" onClick={() => setSaveDialogOpen(true)}>
              <Save size={12} />
              {m.common.saveAs}
            </Button>
            <Button
              size="1"
              variant="soft"
              color="red"
              disabled={!canDelete}
              onClick={() => {
                if (!currentLook) return;
                deleteSavedLook(currentLook.id);
                bump();
              }}
            >
              <Trash2 size={12} />
              {m.common.delete}
            </Button>
            <Button size="1" variant="soft" color="gray" onClick={exportCurrentLook}>
              <Download size={12} />
              {m.common.export}
            </Button>
            <Button size="1" variant="soft" color="gray" onClick={importLookFile}>
              <Upload size={12} />
              {m.common.import}
            </Button>
          </div>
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
    {
      id: 'lighting',
      title: t.lighting,
      defaultOpen: true,
      render: () => (
        <div className="hgrp-field-list">
          <SliderField
            label={t.bangsOverBrows}
            value={hgrpRenderSettings.hairOverBrowOpacity}
            min={0}
            max={1}
            step={0.01}
            onChange={(v) => {
              hgrpRenderSettings.hairOverBrowOpacity = v;
              bump();
            }}
          />
          <Vec3Field
            label={t.lightDirection}
            value={sceneSettings.lightDirection}
            min={-1}
            max={1}
            step={0.01}
            onChange={(next) => {
              sceneSettings.lightDirection = next;
              bump();
            }}
          />
          <SliderField
            label={t.lightIntensity}
            value={sceneSettings.lightIntensity}
            min={0}
            max={3}
            step={0.01}
            onChange={(v) => {
              sceneSettings.lightIntensity = v;
              bump();
            }}
          />
          <ColorField
            label={t.lightColor}
            value={sceneSettings.lightColor}
            onChange={(next) => {
              sceneSettings.lightColor = [next[0], next[1], next[2]];
              bump();
            }}
          />
          <SliderField
            label={t.ambientIntensity}
            value={sceneSettings.ambientIntensity}
            min={0}
            max={1.5}
            step={0.01}
            onChange={(v) => {
              sceneSettings.ambientIntensity = v;
              bump();
            }}
          />
          <SwitchField
            label={t.selfShadow}
            checked={sceneSettings.shadow.enabled}
            onCheckedChange={(v) => {
              sceneSettings.shadow.enabled = v;
              bump();
            }}
          />
          {sceneSettings.shadow.enabled && (
            <>
              <SliderField
                label={t.shadowStrength}
                value={sceneSettings.shadow.strength}
                min={0}
                max={1}
                step={0.01}
                onChange={(v) => {
                  sceneSettings.shadow.strength = v;
                  bump();
                }}
              />
              <SliderField
                label={t.depthBias}
                value={sceneSettings.shadow.depthBias}
                min={0}
                max={0.01}
                step={0.0001}
                onChange={(v) => {
                  sceneSettings.shadow.depthBias = v;
                  bump();
                }}
              />
              <SliderField
                label={t.normalBias}
                value={sceneSettings.shadow.normalBias}
                min={0}
                max={6}
                step={0.1}
                onChange={(v) => {
                  sceneSettings.shadow.normalBias = v;
                  bump();
                }}
              />
            </>
          )}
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
    {
      id: 'light-rig',
      title: t.lightRig,
      badge: `${activeSceneLightCount()} / ${loadedLightCount()}`,
      render: () => (
        <div className="hgrp-field-list">
          <SwitchField
            label={t.rigEnabled}
            checked={hgrpRenderSettings.lights.enabled}
            onCheckedChange={(v) => {
              hgrpRenderSettings.lights.enabled = v;
              bump();
            }}
          />
          <SelectField
            label={t.page}
            value={hgrpLightRig.page}
            options={lightPages.map((page) => ({ value: page, label: page }))}
            onValueChange={(value) => {
              setHGRPLightPage(value as typeof hgrpLightRig.page);
              bump();
            }}
          />
          <SliderField
            label={t.intensityScale}
            value={hgrpRenderSettings.lights.intensityScale}
            min={0}
            max={2}
            step={0.01}
            onChange={(v) => {
              hgrpRenderSettings.lights.intensityScale = v;
              bump();
            }}
          />
          {(['diffuse', 'ramp', 'specular', 'rim', 'fog'] as const).map((typeKey) => (
            <SwitchField
              key={typeKey}
              label={t.lightType(typeKey)}
              checked={hgrpRenderSettings.lights.types[typeKey]}
              onCheckedChange={(v) => {
                hgrpRenderSettings.lights.types[typeKey] = v;
                bump();
              }}
            />
          ))}
        </div>
      ),
    },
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
      id: 'post',
      title: t.post,
      defaultOpen: true,
      render: () => (
        <div className="hgrp-field-list">
          <SliderField
            label={t.exposure}
            value={sceneSettings.exposure}
            min={0.1}
            max={4}
            step={0.01}
            onChange={(v) => {
              sceneSettings.exposure = v;
              bump();
            }}
          />
          <SelectField
            label={t.antiAliasing}
            value={sceneSettings.antiAliasing}
            options={opts.aaModes.map((mode) => ({ value: mode, label: mode }))}
            onValueChange={(value) => {
              sceneSettings.antiAliasing = value as typeof sceneSettings.antiAliasing;
              bump();
            }}
          />
          <SliderField
            label={t.taaBlend}
            value={taaSettings.blend}
            min={0.02}
            max={0.5}
            step={0.01}
            onChange={(v) => {
              taaSettings.blend = v;
              bump();
            }}
          />
          <SwitchField
            label={t.sharpen}
            checked={sharpenSettings.enabled}
            onCheckedChange={(value) => {
              sharpenSettings.enabled = value;
              bump();
            }}
          />
          <SliderField
            label={t.sharpenAmount}
            value={sharpenSettings.amount}
            min={0}
            max={2}
            step={0.01}
            onChange={(v) => {
              sharpenSettings.amount = v;
              bump();
            }}
          />
          <SliderField
            label={t.sharpenRadius}
            value={sharpenSettings.radius}
            min={0.5}
            max={3}
            step={0.05}
            onChange={(v) => {
              sharpenSettings.radius = v;
              bump();
            }}
          />
          <SliderField
            label={t.sharpenThreshold}
            value={sharpenSettings.threshold}
            min={0}
            max={0.1}
            step={0.001}
            onChange={(v) => {
              sharpenSettings.threshold = v;
              bump();
            }}
          />
          <SelectField
            label={t.sharpenTaps}
            value={String(sharpenSettings.taps)}
            options={[
              { value: '1', label: t.sharpenTapOptions[1] },
              { value: '2', label: t.sharpenTapOptions[2] },
              { value: '4', label: t.sharpenTapOptions[4] },
            ]}
            onValueChange={(value) => {
              sharpenSettings.taps = Number(value) as 1 | 2 | 4;
              bump();
            }}
          />
          <SliderField
            label={t.contrast}
            value={tonemapSettings.contrast}
            min={0.5}
            max={2}
            step={0.01}
            onChange={(v) => {
              tonemapSettings.contrast = v;
              bump();
            }}
          />
          <SliderField
            label={t.saturation}
            value={tonemapSettings.saturation}
            min={0}
            max={2}
            step={0.01}
            onChange={(v) => {
              tonemapSettings.saturation = v;
              bump();
            }}
          />
          <ColorField
            label={t.colorFilter}
            value={tonemapSettings.colorFilter}
            onChange={(next) => {
              tonemapSettings.colorFilter = [next[0], next[1], next[2]];
              bump();
            }}
          />
        </div>
      ),
    },
    {
      id: 'bloom',
      title: t.bloom,
      render: () => (
        <div className="hgrp-field-list">
          <SliderField
            label={t.threshold}
            value={bloomSettings.threshold}
            min={0}
            max={4}
            step={0.01}
            onChange={(v) => {
              bloomSettings.threshold = v;
              bump();
            }}
          />
          <SliderField
            label={t.characterThreshold}
            value={bloomSettings.characterThreshold}
            min={0}
            max={4}
            step={0.01}
            onChange={(v) => {
              bloomSettings.characterThreshold = v;
              bump();
            }}
          />
          <SliderField
            label={t.characterIntensity}
            value={bloomSettings.characterIntensity}
            min={0}
            max={4}
            step={0.01}
            onChange={(v) => {
              bloomSettings.characterIntensity = v;
              bump();
            }}
          />
          <SliderField
            label={t.intensity}
            value={bloomSettings.intensity}
            min={0}
            max={4}
            step={0.01}
            onChange={(v) => {
              bloomSettings.intensity = v;
              bump();
            }}
          />
          <SliderField
            label={t.subtract}
            value={bloomSettings.subtract}
            min={0}
            max={1}
            step={0.01}
            onChange={(v) => {
              bloomSettings.subtract = v;
              bump();
            }}
          />
          <SliderField
            label={t.scatter}
            value={bloomSettings.scatter}
            min={0.05}
            max={0.95}
            step={0.01}
            onChange={(v) => {
              bloomSettings.scatter = v;
              bump();
            }}
          />
          <ColorField
            label={t.tint}
            value={bloomSettings.tint}
            onChange={(next) => {
              bloomSettings.tint = [next[0], next[1], next[2]];
              bump();
            }}
          />
          <SliderField
            label={t.maxIterations}
            value={bloomSettings.maxIterations}
            min={1}
            max={8}
            step={1}
            onChange={(v) => {
              bloomSettings.maxIterations = v;
              bump();
            }}
          />
        </div>
      ),
    },
    {
      id: 'debug-view',
      title: t.debugView,
      badge:
        sceneSettings.debugView.view !== 'off' ||
        sceneSettings.debugView.slot >= 0 ||
        sceneSettings.debugView.term !== 0
          ? t.active
          : undefined,
      render: () => <DebugViewFields onChange={bump} />,
    },
  ];

  return (
    <div className="hgrp-section-stack">
      <LazyAccordion sections={sections} />

      <Dialog.Root open={saveDialogOpen} onOpenChange={setSaveDialogOpen}>
        <Dialog.Content maxWidth="360px">
          <Dialog.Title>{t.saveLook}</Dialog.Title>
          <Dialog.Description size="2" mb="3">
            {t.saveLookDescription}
          </Dialog.Description>
          <TextField.Root
            value={lookName}
            placeholder={t.lookName}
            onChange={(event) => setLookName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && lookName.trim()) {
                saveCurrentLook(lookName);
                setSaveDialogOpen(false);
              }
            }}
          />
          <Flex gap="2" mt="4" justify="end">
            <Dialog.Close>
              <Button variant="soft" color="gray">
                {m.common.cancel}
              </Button>
            </Dialog.Close>
            <Button
              onClick={() => {
                saveCurrentLook(lookName);
                setSaveDialogOpen(false);
              }}
            >
              {m.common.save}
            </Button>
          </Flex>
        </Dialog.Content>
      </Dialog.Root>
    </div>
  );
}
