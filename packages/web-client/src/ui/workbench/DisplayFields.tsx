import { PREFERENCES, setPreference } from '../hgrp/preferences';
import { usePreferences } from '../hgrp/components/hooks';
import { useMessages } from '../hgrp/components/messages';
import { ParamFields } from './ParamFields';

type DisplayField = keyof typeof PREFERENCES.display;

/** How densely and how often the scene is rendered, and whether with effects: the `display` preferences, or the `fields` of them named. */
export function DisplayFields({ fields }: { fields?: readonly DisplayField[] }) {
  const values = usePreferences((state) => state.display);
  const t = useMessages().performance;
  const ratios = PREFERENCES.display.pixelRatio.options.map((option) => [option, `${option}×`]);
  const caps = PREFERENCES.display.frameCap.options.map((option) => [option, `${option} FPS`]);
  return (
    <ParamFields
      schema={PREFERENCES.display}
      values={values}
      labels={{ pixelRatio: t.pixelRatio, frameCap: t.cap, effects: t.effects }}
      optionLabels={{
        ...Object.fromEntries([...ratios, ...caps]),
        device: t.pixelRatioDevice(window.devicePixelRatio || 1),
        display: t.capDisplayHint,
      }}
      fields={fields}
      onChange={(name, value) => setPreference('display', name, value)}
    />
  );
}

/** Whether the characters' depth is laid ahead of their shading (the `passes` preferences). */
export function DepthPrepassField() {
  const values = usePreferences((state) => state.passes);
  const t = useMessages().performance;
  return (
    <>
      <ParamFields
        schema={PREFERENCES.passes}
        values={values}
        labels={t.passFields}
        fields={['depthPrepass']}
        onChange={(name, value) => setPreference('passes', name, value)}
      />
      <p className="hgrp-settings-hint">{t.depthPrepassHint}</p>
    </>
  );
}
