import { useState } from 'react';
import { getActiveCameraComponents } from '../store';
import { SliderField, SwitchField } from './ControlFields';
import { useMessages } from './messages';

/** How the orbit camera answers the mouse and touch, and the camera's projection. */
export function CameraSettings() {
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  const t = useMessages().camera;
  const s = useMessages().settings;

  const active = getActiveCameraComponents();
  if (!active) {
    return <div className="hgrp-readout-pill">{t.noCamera}</div>;
  }
  const { control, camera } = active;
  const orbitConfig = control.getOrbitConfig();
  const pushOrbit = (updates: Partial<NonNullable<typeof orbitConfig>>) => {
    control.updateConfig({ orbit: { ...control.getOrbitConfig()!, ...updates } });
    bump();
  };

  return (
    <>
      {orbitConfig && (
        <section className="hgrp-settings-group">
          <h3 className="hgrp-settings-group-title">{t.sensitivity}</h3>
          <div className="hgrp-field-list">
            <SliderField
              label={t.zoomSensitivity}
              value={orbitConfig.zoomSensitivity}
              min={0.0005}
              max={0.02}
              step={0.0005}
              onChange={(v) => pushOrbit({ zoomSensitivity: v })}
            />
            <SliderField
              label={t.rotationSensitivity}
              value={orbitConfig.rotationSensitivity}
              min={0.001}
              max={0.03}
              step={0.001}
              onChange={(v) => pushOrbit({ rotationSensitivity: v })}
            />
            <SliderField
              label={t.panSensitivity}
              value={orbitConfig.panSensitivity}
              min={0.001}
              max={0.05}
              step={0.001}
              onChange={(v) => pushOrbit({ panSensitivity: v })}
            />
            <SliderField
              label={t.moveSpeed}
              value={orbitConfig.moveSpeed}
              min={0.5}
              max={60}
              step={0.5}
              onChange={(v) => pushOrbit({ moveSpeed: v })}
            />
            <SwitchField
              label={t.enableZoom}
              checked={orbitConfig.enableZoom}
              onCheckedChange={(v) => pushOrbit({ enableZoom: v })}
            />
            <SwitchField
              label={t.enableRotation}
              checked={orbitConfig.enableRotation}
              onCheckedChange={(v) => pushOrbit({ enableRotation: v })}
            />
            <SwitchField
              label={t.enablePan}
              checked={orbitConfig.enablePan}
              onCheckedChange={(v) => pushOrbit({ enablePan: v })}
            />
            <SliderField
              label={t.minDistance}
              value={orbitConfig.minDistance}
              min={0.05}
              max={10}
              step={0.05}
              onChange={(v) => pushOrbit({ minDistance: v })}
            />
            <SliderField
              label={t.maxDistance}
              value={orbitConfig.maxDistance}
              min={5}
              max={500}
              step={5}
              onChange={(v) => pushOrbit({ maxDistance: v })}
            />
          </div>
        </section>
      )}
      <section className="hgrp-settings-group">
        <h3 className="hgrp-settings-group-title">{t.projection}</h3>
        <div className="hgrp-field-list">
          <SliderField
            label={t.fov}
            value={camera.fov}
            min={20}
            max={120}
            step={1}
            onChange={(v) => {
              camera.fov = v;
              bump();
            }}
          />
          <SliderField
            label={t.near}
            value={camera.near}
            min={0.001}
            max={5}
            step={0.001}
            onChange={(v) => {
              camera.near = v;
              bump();
            }}
          />
          <SliderField
            label={t.far}
            value={camera.far}
            min={10}
            max={5000}
            step={10}
            onChange={(v) => {
              camera.far = v;
              bump();
            }}
          />
        </div>
      </section>
      {!orbitConfig && <div className="hgrp-readout-pill">{s.orbitOnly}</div>}
    </>
  );
}
