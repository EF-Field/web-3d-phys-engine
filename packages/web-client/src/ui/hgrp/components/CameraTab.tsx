import { Button } from '@radix-ui/themes';
import { Focus, Footprints, LogOut, RotateCcw, ScanFace } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  applyCameraView,
  enterControl,
  exitControl,
  faceCameraSubject,
  frameCameraSubject,
  getActiveCameraComponents,
  resetCameraView,
  setUltimateShowsSquad,
} from '../store';
import { CAMERA_VIEW_PRESETS } from '../../camera/views';
import {
  LazyAccordion,
  SectionDefinition,
  SelectField,
  SliderField,
  SwitchField,
  Vec3Field,
} from './ControlFields';
import { useMessages } from './messages';
import { useText, useWorkbench } from './hooks';

export function CameraTab() {
  const controlMode = useWorkbench((state) => state.control);
  const subjectName = useWorkbench((state) => state.subjectName);
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  const [selectedView, setSelectedView] = useState('');
  const [bodyType, setBodyType] = useState('');
  const t = useMessages().camera;
  const bodyTypeNames = useMessages().clips.bodyTypes;
  const tx = useText();

  // Pull live orbit values only while the Camera tab is mounted
  useEffect(() => {
    let rafId = requestAnimationFrame(function sync() {
      bump();
      rafId = requestAnimationFrame(sync);
    });
    return () => cancelAnimationFrame(rafId);
  }, []);

  const active = getActiveCameraComponents();
  if (!active) {
    return <div className="hgrp-readout-pill">{t.noCamera}</div>;
  }

  const { control, camera, transform } = active;
  const orbitConfig = control.getOrbitConfig();
  const orbitState = control.getOrbitState();
  const pos = transform.getPosition();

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
            <SwitchField
              label={t.ultimateShowsSquad}
              checked={controlMode.ultimateShowsSquad}
              onCheckedChange={setUltimateShowsSquad}
            />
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
        <div className="hgrp-field-list">
          <SelectField
            label={t.presetAngle}
            value={selectedView}
            options={[
              { value: '', label: t.selectPreset },
              ...CAMERA_VIEW_PRESETS.map((view) => ({
                value: view.id,
                label: view.key ? `${tx(view.label)} (${view.key})` : tx(view.label),
              })),
            ]}
            onValueChange={(value) => {
              if (!value) return;
              applyCameraView(value);
              setSelectedView('');
            }}
          />
          <div className="hgrp-action-grid">
            <Button size="1" variant="soft" onClick={frameCameraSubject}>
              <Focus size={12} />
              {t.frame}
            </Button>
            <Button size="1" variant="soft" onClick={faceCameraSubject}>
              <ScanFace size={12} />
              {t.face}
            </Button>
            <Button size="1" variant="soft" color="gray" onClick={resetCameraView}>
              <RotateCcw size={12} />
              {t.reset}
            </Button>
          </div>
        </div>
      ),
    },
  ];

  if (orbitConfig && orbitState) {
    const pushOrbit = (updates: Partial<typeof orbitConfig>) => {
      control.updateConfig({ orbit: { ...control.getOrbitConfig()!, ...updates } });
      bump();
    };

    sections.push({
      id: 'orbit',
      title: t.orbit,
      defaultOpen: true,
      render: () => (
        <div className="hgrp-field-list">
          <Vec3Field
            label={t.target}
            value={[orbitConfig.target[0], orbitConfig.target[1], orbitConfig.target[2]]}
            step={0.05}
            onChange={(next) => {
              control.updateOrbitState({ target: next });
              bump();
            }}
          />
          <SliderField
            label={t.distance}
            value={orbitState.distance}
            min={orbitConfig.minDistance}
            max={orbitConfig.maxDistance}
            step={0.05}
            onChange={(next) => {
              control.updateOrbitState({ distance: next });
              bump();
            }}
          />
          <SliderField
            label={t.azimuth}
            value={(orbitState.azimuth * 180) / Math.PI}
            min={-180}
            max={180}
            step={0.5}
            onChange={(deg) => {
              control.updateOrbitState({ azimuth: (deg * Math.PI) / 180 });
              bump();
            }}
          />
          <SliderField
            label={t.elevation}
            value={(orbitState.elevation * 180) / Math.PI}
            min={-89}
            max={89}
            step={0.5}
            onChange={(deg) => {
              control.updateOrbitState({ elevation: (deg * Math.PI) / 180 });
              bump();
            }}
          />
          <div className="hgrp-readout-pill">
            {t.position}: [{pos[0].toFixed(2)}, {pos[1].toFixed(2)}, {pos[2].toFixed(2)}]
          </div>
        </div>
      ),
    });
  }

  return <LazyAccordion sections={sections} />;
}
