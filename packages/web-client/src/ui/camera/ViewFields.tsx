import { Button } from '@radix-ui/themes';
import { Focus, RotateCcw, ScanFace } from 'lucide-react';
import { SelectField } from '../hgrp/components/ControlFields';
import { CAMERA_VIEW_PRESETS, type CameraViewPreset } from './views';

export interface ViewFieldsText {
  presetAngle: string;
  selectPreset: string;
  frame: string;
  face: string;
  reset: string;
}

export const VIEW_FIELDS_TEXT: ViewFieldsText = {
  presetAngle: 'Preset',
  selectPreset: 'Select preset…',
  frame: 'Frame (F)',
  face: 'Face (G)',
  reset: 'Reset (Home)',
};

export interface ViewActions {
  preset: (id: string) => void;
  focus: () => void;
  face: () => void;
  reset: () => void;
}

interface ViewFieldsProps {
  views: ViewActions;
  text?: ViewFieldsText;
  presetLabel?: (preset: CameraViewPreset) => string;
}

/** The camera's preset angles and the frame / face / reset actions. */
export function ViewFields({
  views,
  text = VIEW_FIELDS_TEXT,
  presetLabel = (preset) => preset.label.en,
}: ViewFieldsProps) {
  return (
    <div className="hgrp-field-list">
      <SelectField
        label={text.presetAngle}
        value=""
        options={[
          { value: '', label: text.selectPreset },
          ...CAMERA_VIEW_PRESETS.map((preset) => ({
            value: preset.id,
            label: preset.key ? `${presetLabel(preset)} (${preset.key})` : presetLabel(preset),
          })),
        ]}
        onValueChange={(value) => value && views.preset(value)}
      />
      <div className="hgrp-action-grid">
        <Button size="1" variant="soft" onClick={() => views.focus()}>
          <Focus size={12} />
          {text.frame}
        </Button>
        <Button size="1" variant="soft" onClick={() => views.face()}>
          <ScanFace size={12} />
          {text.face}
        </Button>
        <Button size="1" variant="soft" color="gray" onClick={() => views.reset()}>
          <RotateCcw size={12} />
          {text.reset}
        </Button>
      </div>
    </div>
  );
}
