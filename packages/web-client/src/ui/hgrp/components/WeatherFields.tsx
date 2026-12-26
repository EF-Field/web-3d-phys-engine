import {
  WEATHER_PARAMS,
  WEATHER_PREVIEW_PARAMS,
  type WeatherComponent,
} from '@ecs/components/environment/WeatherComponent';
import type { WindComponent } from '@ecs/components/environment/WindComponent';
import { paramDefaults } from '@renderer/params/schema';
import { SliderField, SwitchField } from '../../workbench/ControlFields';
import { useMessages } from './messages';
import { ParamFields } from '../../workbench/ParamFields';
import { WindCompass } from './WindCompass';

interface WeatherFieldsProps {
  weather: WeatherComponent;
  wind: WindComponent | undefined;
  onChange: () => void;
}

// The rain and the snow on the characters, as the weather drives them (they soak and dry, the snow
// builds up and melts, over time), and the preview that shows every character at fixed intensities
// instead
export function WeatherFields({ weather, wind, onChange }: WeatherFieldsProps) {
  const t = useMessages().weather;
  const preview = weather.preview;
  const setPreview = (patch: Partial<NonNullable<typeof preview>>) => {
    if (!preview) return;
    weather.preview = { ...preview, ...patch };
    onChange();
  };

  return (
    <div className="hgrp-field-list">
      <ParamFields
        schema={WEATHER_PARAMS}
        values={weather}
        labels={t}
        onChange={(name, value) => {
          (weather as unknown as Record<string, unknown>)[name] = value;
          // Turned on at no intensity, it would show nothing
          if (value === true && name === 'raining' && weather.rainIntensity <= 0) {
            weather.rainIntensity = 60;
          }
          if (value === true && name === 'snowing' && weather.snowIntensity <= 0) {
            weather.snowIntensity = 60;
          }
          onChange();
        }}
      />
      {wind && (
        <>
          <SliderField
            label={t.windSpeed}
            value={wind.speed}
            min={0}
            max={20}
            step={0.1}
            onChange={(v) => {
              wind.speed = v;
              onChange();
            }}
          />
          <WindCompass wind={wind} onChange={onChange} />
          <p className="hgrp-field-hint">{t.windClothHint}</p>
        </>
      )}
      <SwitchField
        label={t.preview}
        checked={preview !== undefined}
        onCheckedChange={(v) => {
          weather.preview = v ? paramDefaults(WEATHER_PREVIEW_PARAMS) : undefined;
          onChange();
        }}
      />
      {preview && (
        <ParamFields
          schema={WEATHER_PREVIEW_PARAMS}
          values={preview}
          labels={t}
          onChange={(name, value) => setPreview({ [name]: value })}
        />
      )}
    </div>
  );
}
