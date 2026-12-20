import { resetWuwaCalibration, WUWA_CALIBRATION, wuwaCalibration } from '@wuwa/render/calibration';
import { ParamFields } from '../hgrp/components/ParamFields';
import { ResetButton } from '../hgrp/components/ControlFields';
import { useText } from '../hgrp/components/hooks';
import type { Text } from '../i18n/text';

const LABELS: Readonly<Record<string, Text>> = {
  characterLight: { zh: '角色主光 C_lit', en: 'Character light (C_lit)' },
  characterRim: { zh: '角色边缘光 C_rim', en: 'Character rim (C_rim)' },
  rimDirection: { zh: '边缘光方向', en: 'Rim light direction' },
  characterAmbient: { zh: '角色环境光 C_amb', en: 'Character ambient (C_amb)' },
  ambientIntensity: { zh: '环境光强度', en: 'Ambient intensity' },
  shadowLightShare: { zh: '暗部主光份额', en: 'Key light in shadow' },
  castShadowWeight: { zh: '投影压暗程度', en: 'Cast shadow weight' },
  timeOfDay: { zh: '星空时刻', en: 'Starry sky hour' },
  outlinePixelScale: { zh: '描边最小像素 (1080p)', en: 'Outline pixel floor (1080p)' },
  reset: { zh: '恢复默认', en: 'Reset' },
};

/** The wuwa family's calibration block: the values a game screenshot is matched with. */
export function CalibrationFields({ onChange }: { onChange: () => void }) {
  const tx = useText();
  const labels = Object.fromEntries(Object.entries(LABELS).map(([key, text]) => [key, tx(text)]));
  return (
    <div className="hgrp-field-list">
      <ParamFields
        schema={WUWA_CALIBRATION}
        values={wuwaCalibration}
        labels={labels}
        onChange={(name, value) => {
          (wuwaCalibration as Record<string, unknown>)[name] = value;
          onChange();
        }}
      />
      <ResetButton
        label={labels.reset}
        onClick={() => {
          resetWuwaCalibration();
          onChange();
        }}
      />
    </div>
  );
}
