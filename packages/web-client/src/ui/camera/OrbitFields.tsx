import type { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import type { Camera3DComponent } from '@ecs/components/rendering/camera/Camera3DComponent';
import type { CameraControlComponent } from '@ecs/components/rendering/camera/CameraControlComponent';
import { SliderField, Vec3Field } from '../hgrp/components/ControlFields';

export interface OrbitFieldsText {
  target: string;
  distance: string;
  azimuth: string;
  elevation: string;
  fov: string;
  position: string;
}

export const ORBIT_FIELDS_TEXT: OrbitFieldsText = {
  target: 'Target',
  distance: 'Distance',
  azimuth: 'Azimuth',
  elevation: 'Elevation',
  fov: 'Field of view',
  position: 'Position',
};

interface OrbitFieldsProps {
  control: CameraControlComponent;
  camera: Camera3DComponent;
  transform: Transform3DComponent;
  text?: OrbitFieldsText;
  // The fields show live values: the caller re-renders them each frame and after an edit
  onChange: () => void;
}

/**
 * The orbit controller's goal and the lens. The controller derives the transform from these
 * every frame, so they are what the user acts on; the position is only shown, as what they
 * produce.
 */
export function OrbitFields({
  control,
  camera,
  transform,
  text: t = ORBIT_FIELDS_TEXT,
  onChange,
}: OrbitFieldsProps) {
  const orbitConfig = control.getOrbitConfig();
  const orbitState = control.getOrbitState();
  if (!orbitConfig || !orbitState) return null;
  const pos = transform.getPosition();
  return (
    <div className="hgrp-field-list">
      <Vec3Field
        label={t.target}
        value={[orbitConfig.target[0], orbitConfig.target[1], orbitConfig.target[2]]}
        step={0.05}
        onChange={(next) => {
          control.updateOrbitState({ target: next });
          onChange();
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
          onChange();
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
          onChange();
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
          onChange();
        }}
      />
      <SliderField
        label={t.fov}
        value={camera.fov}
        min={20}
        max={120}
        step={1}
        onChange={(v) => {
          camera.fov = v;
          onChange();
        }}
      />
      <div className="hgrp-readout-pill">
        {t.position}: [{pos[0].toFixed(2)}, {pos[1].toFixed(2)}, {pos[2].toFixed(2)}]
      </div>
    </div>
  );
}
