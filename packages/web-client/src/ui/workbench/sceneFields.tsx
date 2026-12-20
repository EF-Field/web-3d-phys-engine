import { GRADING_PARAMS } from '@renderer/webGPU/renderer/passes/grading';
import { bloomSettings } from '@renderer/webGPU/renderer/passes/BloomPass';
import { gradingSettings } from '@renderer/webGPU/renderer/passes/grading';
import {
  ATMOSPHERE_PARAMS,
  CLOUD_PARAMS,
  type EnvironmentSource,
  sceneEnvironment,
} from '@renderer/webGPU/renderer/sceneEnvironment';
import { sceneSettings } from '@renderer/webGPU/renderer/sceneSettings';
import type { ReactNode } from 'react';
import {
  applyFloorSettings,
  FLOOR_PARAMS,
  floorFields,
  floorSettings,
} from '../../stages/backdrop';
import {
  ColorField,
  ResetButton,
  SelectField,
  SliderField,
  SwitchField,
  Vec3Field,
} from '../hgrp/components/ControlFields';
import { usePreferences } from '../hgrp/components/hooks';
import { useMessages } from '../hgrp/components/messages';
import { ParamFields } from '../hgrp/components/ParamFields';
import { PREFERENCES, resetPreferences, setPreference } from '../hgrp/preferences';

// The renderer's scene settings as every stage's workbench shows them: the light, the post chain,
// the bloom, the image filters, the environment and the backdrop. A stage adds its own fields as
// children (its light rig's, its HDRIs) and its own reset when it keeps the values in a look.

interface SceneFieldsProps {
  // The values live in the renderer's settings: the caller re-renders after an edit
  onChange: () => void;
  onReset?: () => void;
  children?: ReactNode;
}

const SHARPEN_FIELDS = ['sharpenAmount', 'sharpenRadius', 'sharpenThreshold', 'sharpenTaps'];

/** The key light, the ambient and the self shadow. */
export function LightingFields({ onChange, onReset, children }: SceneFieldsProps) {
  const m = useMessages();
  const t = m.stage;
  return (
    <div className="hgrp-field-list">
      {children}
      <Vec3Field
        label={t.lightDirection}
        value={sceneSettings.lightDirection}
        min={-1}
        max={1}
        step={0.01}
        onChange={(next) => {
          sceneSettings.lightDirection = next;
          onChange();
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
          onChange();
        }}
      />
      <ColorField
        label={t.lightColor}
        value={sceneSettings.lightColor}
        onChange={(next) => {
          sceneSettings.lightColor = [next[0], next[1], next[2]];
          onChange();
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
          onChange();
        }}
      />
      <SwitchField
        label={t.selfShadow}
        checked={sceneSettings.shadow.enabled}
        onCheckedChange={(v) => {
          sceneSettings.shadow.enabled = v;
          onChange();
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
              onChange();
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
              onChange();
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
              onChange();
            }}
          />
        </>
      )}
      {onReset && <ResetButton label={m.settings.reset} onClick={onReset} />}
    </div>
  );
}

/** Exposure and grading. */
export function PostFields({ onChange, onReset, children }: SceneFieldsProps) {
  const m = useMessages();
  const t = m.stage;
  return (
    <div className="hgrp-field-list">
      <SliderField
        label={t.exposure}
        value={sceneSettings.exposure}
        min={0.1}
        max={4}
        step={0.01}
        onChange={(v) => {
          sceneSettings.exposure = v;
          onChange();
        }}
      />
      <ParamFields
        schema={GRADING_PARAMS}
        values={gradingSettings}
        labels={t}
        onChange={(name, value) => {
          (gradingSettings as Record<string, unknown>)[name] = value;
          onChange();
        }}
      />
      {onReset && <ResetButton label={m.settings.reset} onClick={onReset} />}
    </div>
  );
}

/** The bloom. */
export function BloomFields({ onChange, onReset, children }: SceneFieldsProps) {
  const m = useMessages();
  const t = m.stage;
  return (
    <div className="hgrp-field-list">
      <SliderField
        label={t.threshold}
        value={bloomSettings.threshold}
        min={0}
        max={4}
        step={0.01}
        onChange={(v) => {
          bloomSettings.threshold = v;
          onChange();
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
          onChange();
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
          onChange();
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
          onChange();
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
          onChange();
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
          onChange();
        }}
      />
      <ColorField
        label={t.tint}
        value={bloomSettings.tint}
        onChange={(next) => {
          bloomSettings.tint = [next[0], next[1], next[2]];
          onChange();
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
          onChange();
        }}
      />
      {onReset && <ResetButton label={m.settings.reset} onClick={onReset} />}
    </div>
  );
}

/** Preferences, not parts of a look: they stay as the looks change. */
export function ImageFilterFields() {
  const m = useMessages();
  const t = m.stage;
  const image = usePreferences((state) => state.image);
  return (
    <div className="hgrp-field-list">
      <ParamFields
        schema={PREFERENCES.image}
        values={image}
        onChange={(name, value) => setPreference('image', name, value)}
        labels={t}
        optionLabels={{ ...m.settings.antiAliasing, ...t.sharpenTapOptions }}
        // What tunes a filter shows while the filter is on
        fields={[
          'antiAliasing',
          ...(image.antiAliasing.startsWith('taa') ? ['taaBlend'] : []),
          'sharpen',
          ...(image.sharpen ? SHARPEN_FIELDS : []),
        ]}
      />
      <ResetButton label={m.settings.reset} onClick={() => resetPreferences('image')} />
    </div>
  );
}

/** The sky and the image-based light: a stage's own sources go in as children. */
export function EnvironmentFields({ onChange, onReset, children }: SceneFieldsProps) {
  const m = useMessages();
  const t = m.stage;
  return (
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
          onChange();
        }}
      />
      {sceneEnvironment.source === 'procedural' && (
        <ParamFields
          schema={ATMOSPHERE_PARAMS}
          values={sceneEnvironment.atmosphere}
          labels={t.atmosphereFields}
          onChange={(name, value) => {
            (sceneEnvironment.atmosphere as Record<string, unknown>)[name] = value;
            onChange();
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
            onChange();
          }}
        />
      )}
      {children}
      <SliderField
        label={t.rotation}
        value={sceneEnvironment.yaw}
        min={-180}
        max={180}
        step={1}
        onChange={(v) => {
          sceneEnvironment.yaw = v;
          onChange();
        }}
      />
    </div>
  );
}

/** The background colour and the floor. */
export function BackdropFields({ onChange, onReset, children }: SceneFieldsProps) {
  const m = useMessages();
  const t = m.stage;
  return (
    <div className="hgrp-field-list">
      <ColorField
        label={t.background}
        value={sceneSettings.clearColor}
        onChange={(next) => {
          sceneSettings.clearColor = [next[0], next[1], next[2]];
          applyFloorSettings();
          onChange();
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
          onChange();
        }}
      />
    </div>
  );
}
