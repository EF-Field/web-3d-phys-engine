import { Button } from '@radix-ui/themes';
import { Footprints, LogOut } from 'lucide-react';
import { useState } from 'react';
import {
  applyCameraView,
  enterControl,
  exitControl,
  faceCameraSubject,
  frameCameraSubject,
  resetCameraView,
} from '../store';
import { getActiveCameraComponents } from '../../workbench/world';
import { OrbitFields } from '../../camera/OrbitFields';
import { ViewFields } from '../../camera/ViewFields';
import { useFrameTick } from '../../useFrameTick';
import { LazyAccordion, SectionDefinition, SelectField } from '../../workbench/ControlFields';
import { useMessages } from './messages';
import { useText, useWorkbench } from './hooks';

const VIEWS = {
  preset: applyCameraView,
  focus: frameCameraSubject,
  face: faceCameraSubject,
  reset: resetCameraView,
};

export function CameraTab() {
  const controlMode = useWorkbench((state) => state.control);
  const subjectName = useWorkbench((state) => state.subjectName);
  // Pull live orbit values only while the Camera tab is mounted
  const bump = useFrameTick();
  const [bodyType, setBodyType] = useState('');
  const t = useMessages().camera;
  const bodyTypeNames = useMessages().clips.bodyTypes;
  const tx = useText();

  const active = getActiveCameraComponents();
  if (!active) {
    return <div className="hgrp-readout-pill">{t.noCamera}</div>;
  }

  const { control, camera, transform } = active;

  const controlled = controlMode.controlled;
  const sections: SectionDefinition[] = [
    {
      id: 'control',
      title: t.control,
      defaultOpen: true,
      render: () =>
        controlled ? (
          <div className="hgrp-field-list">
            <div className="hgrp-readout-pill">
              {t.locomotion(
                tx(controlled.name),
                bodyTypeNames[controlled.bodyType] ?? controlled.bodyType,
              )}
            </div>
            <div className="hgrp-readout-pill">{t.controlHelp}</div>
            <Button size="1" variant="soft" onClick={exitControl}>
              <LogOut size={12} />
              {t.exitControl}
            </Button>
          </div>
        ) : controlMode.available ? (
          <div className="hgrp-field-list">
            {controlMode.bodyTypes.length > 0 && (
              <SelectField
                label={t.locomotionSet}
                value={bodyType}
                options={[
                  { value: '', label: t.chooseBodyType },
                  ...controlMode.bodyTypes.map((type) => ({
                    value: type,
                    label: bodyTypeNames[type] ?? type,
                  })),
                ]}
                onValueChange={setBodyType}
              />
            )}
            <Button
              size="1"
              variant="soft"
              disabled={controlMode.bodyTypes.length > 0 && !bodyType}
              onClick={() => void enterControl(bodyType || undefined)}
            >
              <Footprints size={12} />
              {t.controlSubject(subjectName ? tx(subjectName) : '')}
            </Button>
          </div>
        ) : (
          <div className="hgrp-readout-pill">{t.needsAvatar}</div>
        ),
    },
    {
      id: 'views',
      title: t.quickViews,
      defaultOpen: true,
      render: () => (
        <ViewFields views={VIEWS} text={t} presetLabel={(preset) => tx(preset.label)} />
      ),
    },
  ];

  if (control.getOrbitConfig() && control.getOrbitState()) {
    sections.push({
      id: 'orbit',
      title: t.orbit,
      defaultOpen: true,
      render: () => (
        <OrbitFields
          control={control}
          camera={camera}
          transform={transform}
          text={t}
          onChange={bump}
        />
      ),
    });
  }

  return <LazyAccordion sections={sections} />;
}
