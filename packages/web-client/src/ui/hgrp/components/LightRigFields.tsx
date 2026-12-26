import type { HGRPCharacter } from '@hgrp/prefabs/character';
import { useState } from 'react';
import { getStageDebugOptions, resetLookSection } from '../store';
import { ResetButton, SelectField, SliderField, SwitchField } from '../../workbench/ControlFields';
import { useMessages } from './messages';

/** The lights the loaded characters' rigs feed the shading, of the rig badge's count. */
export function lightRigBadge(): string {
  const { activeSceneLightCount, loadedLightCount } = getStageDebugOptions();
  return `${activeSceneLightCount()} / ${loadedLightCount()}`;
}

/**
 * The switches every character's light rig shares: whether the rigs light at all, which page
 * lights them, the intensity scale and the light types.
 */
export function LightRigFields() {
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  const m = useMessages();
  const t = m.stage;
  const { hgrpRenderSettings, hgrpLightRig, lightPages, setHGRPLightPage } = getStageDebugOptions();
  return (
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
      <ResetButton
        label={m.settings.reset}
        onClick={() => {
          resetLookSection('rig');
          bump();
        }}
      />
    </div>
  );
}

/** A character's own rig: the group lit now and its lights, one at a time. */
export function CharacterLightFields({ character }: { character: HGRPCharacter }) {
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  const m = useMessages();
  const t = m.stage;
  const { rigLights, setRigLight, resetRigLights } = getStageDebugOptions();
  const rig = rigLights(character);
  if (!rig) return null;
  return (
    <div className="hgrp-field-list">
      <div className="hgrp-field-hint">{t.rigGroup(rig.group)}</div>
      {rig.lights.map((light) => (
        <div key={light.id} className="hgrp-field-list">
          <SwitchField
            label={t.rigLightLabel(light.name, light.type, light.follows, light.fogAlpha)}
            checked={light.enabled}
            onCheckedChange={(v) => {
              setRigLight(light.id, { enabled: v });
              bump();
            }}
          />
          <SliderField
            label={t.rigLightIntensity(light.authoredIntensity)}
            value={light.intensity}
            min={0}
            max={Math.max(light.authoredIntensity * 3, 1)}
            step={0.01}
            onChange={(v) => {
              setRigLight(light.id, { intensity: v });
              bump();
            }}
          />
        </div>
      ))}
      <ResetButton
        label={m.settings.reset}
        onClick={() => {
          resetRigLights(character);
          bump();
        }}
      />
    </div>
  );
}
