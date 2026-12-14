import { Button } from '@radix-ui/themes';
import { useState } from 'react';
import { getStageDebugOptions } from '../store';
import { SelectField, SliderField, SwitchField } from './ControlFields';
import { useMessages } from './messages';

/** The shading debug views: a lighting term, a texture slot or a frame target in place of the picture. */
export function DebugViewFields() {
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  const t = useMessages().stage;
  const opts = getStageDebugOptions();
  const { sceneSettings, hgrpRenderSettings } = opts;
  return (
    <div className="hgrp-field-list">
      <SelectField
        label={t.lightingTerm}
        value={String(sceneSettings.debugView.term)}
        options={opts.terms.map((name, index) => ({ value: String(index), label: name }))}
        onValueChange={(value) => {
          sceneSettings.debugView.term = Number(value);
          bump();
        }}
      />
      <SwitchField
        label={t.hideShadowShells}
        checked={hgrpRenderSettings.hideShadowShells}
        onCheckedChange={(value) => {
          hgrpRenderSettings.hideShadowShells = value;
          bump();
        }}
      />
      <SliderField
        label={t.termGain}
        value={sceneSettings.debugView.termGain}
        min={0.25}
        max={16}
        step={0.25}
        onChange={(v) => {
          sceneSettings.debugView.termGain = v;
          bump();
        }}
      />
      <SelectField
        label={t.textureSlot}
        value={String(sceneSettings.debugView.slot)}
        options={[
          { value: '-1', label: 'off' },
          ...opts.slots.map((name, index) => ({ value: String(index), label: name })),
        ]}
        onValueChange={(value) => {
          sceneSettings.debugView.slot = Number(value);
          bump();
        }}
      />
      <SelectField
        label={t.channel}
        value={String(sceneSettings.debugView.channel)}
        options={opts.channels.map((name, index) => ({ value: String(index), label: name }))}
        onValueChange={(value) => {
          sceneSettings.debugView.channel = Number(value);
          bump();
        }}
      />
      <SelectField
        label={t.frameView}
        value={sceneSettings.debugView.view}
        options={opts.views.map((name) => ({ value: name, label: name }))}
        onValueChange={(value) => {
          sceneSettings.debugView.view = value as typeof sceneSettings.debugView.view;
          bump();
        }}
      />
      <SliderField
        label={t.bloomLevel}
        value={sceneSettings.debugView.bloomLevel}
        min={0}
        max={7}
        step={1}
        onChange={(v) => {
          sceneSettings.debugView.bloomLevel = v;
          bump();
        }}
      />
      <SliderField
        label={t.diffGain}
        value={sceneSettings.debugView.diffGain}
        min={1}
        max={64}
        step={1}
        onChange={(v) => {
          sceneSettings.debugView.diffGain = v;
          bump();
        }}
      />
      <div className="hgrp-action-grid">
        <Button size="1" variant="soft" onClick={() => opts.requestFrameHold()}>
          {t.holdFrame}
        </Button>
      </div>
      <div className="hgrp-readout-pill">{t.heatLegend}</div>
    </div>
  );
}
