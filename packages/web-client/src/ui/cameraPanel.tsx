import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { Camera3DComponent } from '@ecs/components/rendering/camera/Camera3DComponent';
import { CameraControlComponent } from '@ecs/components/rendering/camera/CameraControlComponent';
import { Entity } from '@ecs/core/ecs/Entity';
import { Theme } from '@radix-ui/themes';
import { createRoot } from 'react-dom/client';
import { OrbitFields } from './camera/OrbitFields';
import { ViewFields } from './camera/ViewFields';
import { cameraViews } from './camera/views';
import { FloatingPanel } from './debugPanel';
import {
  LazyAccordion,
  type SectionDefinition,
  SliderField,
  SwitchField,
} from './hgrp/components/ControlFields';
import { useFrameTick } from './useFrameTick';

/**
 * Camera parameters, editable (top-left).
 *
 * The orbit controller is the authority: it derives the transform from target/azimuth/
 * elevation/distance every frame, so the fields edit the controller's config and state, plus
 * the projection scalars (rebuilt into a matrix every frame by WebGPURenderSystem, so writing
 * the field is enough). Config edits go through updateConfig with the live orbit config spread
 * underneath: the component replaces its nested config object on every update, so a copy taken
 * earlier would both go stale and, spread back, revert whatever another field changed since.
 */
export function mountCameraPanel(camera: Entity): () => void {
  const control = camera.tryGetComponent(CameraControlComponent);
  const lens = camera.tryGetComponent(Camera3DComponent);
  const transform = camera.tryGetComponent(Transform3DComponent);
  if (!control || !lens || !transform) {
    console.warn('[cameraPanel] camera entity lacks control/camera/transform, panel not mounted');
    return () => {};
  }

  const host = document.createElement('div');
  host.id = 'camera-panel-root';
  document.body.appendChild(host);
  const root = createRoot(host);
  root.render(
    <Theme appearance="dark" accentColor="amber" hasBackground={false}>
      <FloatingPanel title="Camera" className="camera" position={{ left: 10, top: 10 }}>
        <div className="hgrp-inspector-scroll">
          <CameraFields control={control} lens={lens} transform={transform} />
        </div>
      </FloatingPanel>
    </Theme>,
  );
  return () => {
    root.unmount();
    host.remove();
  };
}

interface CameraFieldsProps {
  control: CameraControlComponent;
  lens: Camera3DComponent;
  transform: Transform3DComponent;
}

type Tunable = 'zoomSensitivity' | 'rotationSensitivity' | 'panSensitivity' | 'moveSpeed';

// Zoom is exponential per wheel unit, rotation / pan are radians / units per pixel, moveSpeed is
// units per second before the sprint multiplier
const TUNABLES: { key: Tunable; min: number; max: number; step: number }[] = [
  { key: 'zoomSensitivity', min: 0.0005, max: 0.02, step: 0.0005 },
  { key: 'rotationSensitivity', min: 0.001, max: 0.03, step: 0.001 },
  { key: 'panSensitivity', min: 0.001, max: 0.05, step: 0.001 },
  { key: 'moveSpeed', min: 0.5, max: 60, step: 0.5 },
];

const SWITCHES = ['enableZoom', 'enableRotation', 'enablePan'] as const;

function CameraFields({ control, lens, transform }: CameraFieldsProps) {
  // Dragging in the viewport moves the same orbit state: the fields follow it
  const bump = useFrameTick();
  const orbit = control.getOrbitConfig();
  type OrbitConfig = NonNullable<typeof orbit>;
  const pushOrbit = (updates: Partial<OrbitConfig>) => {
    control.updateConfig({ orbit: { ...control.getOrbitConfig()!, ...updates } });
    bump();
  };

  const sections: SectionDefinition[] = [
    {
      id: 'views',
      title: 'Views',
      defaultOpen: true,
      render: () => <ViewFields views={cameraViews()} />,
    },
    {
      id: 'orbit',
      title: 'Orbit',
      defaultOpen: true,
      render: () => (
        <OrbitFields control={control} camera={lens} transform={transform} onChange={bump} />
      ),
    },
  ];

  if (orbit) {
    sections.push({
      id: 'controls',
      title: 'Controls',
      render: () => (
        <div className="hgrp-field-list">
          {TUNABLES.map(({ key, min, max, step }) => (
            <SliderField
              key={key}
              label={key}
              value={orbit[key]}
              min={min}
              max={max}
              step={step}
              onChange={(value) => pushOrbit({ [key]: value })}
            />
          ))}
          {SWITCHES.map((key) => (
            <SwitchField
              key={key}
              label={key}
              checked={orbit[key]}
              onCheckedChange={(checked) => pushOrbit({ [key]: checked })}
            />
          ))}
          <SliderField
            label="minDistance"
            value={orbit.minDistance}
            min={0.05}
            max={10}
            step={0.05}
            onChange={(value) => pushOrbit({ minDistance: value })}
          />
          <SliderField
            label="maxDistance"
            value={orbit.maxDistance}
            min={5}
            max={500}
            step={5}
            onChange={(value) => pushOrbit({ maxDistance: value })}
          />
        </div>
      ),
    });
  }

  sections.push({
    id: 'projection',
    title: 'Projection',
    render: () => (
      <div className="hgrp-field-list">
        <SliderField
          label="near"
          value={lens.near}
          min={0.001}
          max={5}
          step={0.001}
          onChange={(value) => {
            lens.near = value;
            bump();
          }}
        />
        <SliderField
          label="far"
          value={lens.far}
          min={10}
          max={5000}
          step={10}
          onChange={(value) => {
            lens.far = value;
            bump();
          }}
        />
      </div>
    ),
  });

  return <LazyAccordion sections={sections} />;
}
