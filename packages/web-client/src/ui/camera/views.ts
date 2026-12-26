import { Camera3DComponent } from '@ecs/components/rendering/camera/Camera3DComponent';
import { CameraControlComponent } from '@ecs/components/rendering/camera/CameraControlComponent';
import type { OrbitView } from '@ecs/components/rendering/camera/CameraControlTypes';
import { Entity } from '@ecs/core/ecs/Entity';
import { World } from '@ecs/core/ecs/World';
import { OrbitCameraControlSystem } from '@ecs/systems/rendering/OrbitCameraControlSystem';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import type { Text } from '../i18n/text';
import { registerShortcut } from '../shortcuts';

import type { WorldSphere } from '@ecs/utils/worldBounds';

export type { WorldSphere };

// The named angles a showcase screen cycles through. Azimuth 0 looks down -z at the
// character's front (the row faces +z); elevation is signed up.
export interface CameraViewPreset {
  id: string;
  label: Text;
  key?: string;
  azimuth: number;
  elevation: number;
}

const degrees = (value: number) => (value * Math.PI) / 180;

export const CAMERA_VIEW_PRESETS: readonly CameraViewPreset[] = [
  {
    id: 'front',
    label: { en: 'Front', zh: '正面' },
    key: '1',
    azimuth: 0,
    elevation: degrees(4),
  },
  {
    id: 'three-quarter',
    label: { en: 'Three-quarter', zh: '四分之三侧' },
    azimuth: degrees(35),
    elevation: degrees(10),
  },
  {
    id: 'side',
    label: { en: 'Side', zh: '侧面' },
    key: '3',
    azimuth: degrees(90),
    elevation: degrees(4),
  },
  { id: 'back', label: { en: 'Back', zh: '背面' }, azimuth: degrees(180), elevation: degrees(4) },
  {
    id: 'top',
    label: { en: 'Top', zh: '顶部' },
    key: '7',
    azimuth: 0,
    elevation: degrees(80),
  },
];

// What F and a view preset frame: the stage that has characters on it says which sphere,
// and says nothing when there is nothing to frame (the camera then keeps its target).
export interface FocusProvider {
  // The sphere to frame for the whole-figure views
  body(): WorldSphere | undefined;
  // The sphere to frame for the face close-up
  head(): WorldSphere | undefined;
}

let provider: FocusProvider | undefined;

export interface CameraMoveOptions {
  // false lands the view this tick instead of through the damped transition
  animate?: boolean;
}

export function setFocusProvider(next: FocusProvider | undefined): void {
  provider = next;
}

/**
 * The camera moves the UI can ask for: presets, focus and reset, all through the orbit
 * system's view API so each one arrives as a damped transition (or, with `animate: false`,
 * lands this tick).
 */
export class CameraViews {
  private readonly orbit: OrbitCameraControlSystem | null;
  // What the last framing move aimed at, and so what a lock keeps in the middle: a face
  // close-up must stay on the face, not snap back to the body's centre
  private subject: keyof FocusProvider = 'body';
  private readonly listeners = new Set<() => void>();
  // The whole-figure views aim this share of the body's radius above its centre
  private lift = 0;

  constructor(
    world: World,
    private readonly camera: Entity,
  ) {
    this.orbit = world.getSystem<OrbitCameraControlSystem>(
      'OrbitCameraControlSystem',
      SystemPriorities.INPUT,
    );
  }

  // A layout whose controls cover the top of the screen frames the figure lower
  setFramingLift(lift: number): void {
    this.lift = lift;
  }

  preset(id: string, { animate }: CameraMoveOptions = {}): boolean {
    const preset = CAMERA_VIEW_PRESETS.find((entry) => entry.id === id);
    if (!preset) return false;
    if (!this.orbit) return true;
    this.subject = 'body';
    const angles = { azimuth: preset.azimuth, elevation: preset.elevation };
    const sphere = provider?.body();
    if (sphere) {
      this.orbit.frame(this.camera, sphere, { ...angles, lift: this.lift, animate });
    } else {
      this.orbit.setView(this.camera, angles, { animate });
    }
    return true;
  }

  // Frame the body. The angles stay where the user left them, or, with resetAngles, return to
  // the home view's (the angles the stage opened with)
  focus({
    resetAngles = false,
    animate,
  }: { resetAngles?: boolean } & CameraMoveOptions = {}): void {
    this.subject = 'body';
    const sphere = provider?.body();
    if (!sphere) return;
    const home = resetAngles
      ? this.camera
          .getComponent<CameraControlComponent>(CameraControlComponent.componentName)
          ?.getOrbitHome()
      : undefined;
    this.orbit?.frame(
      this.camera,
      sphere,
      home
        ? { azimuth: home.azimuth, elevation: home.elevation, lift: this.lift, animate }
        : { lift: this.lift, animate },
    );
  }

  // A portrait: the head sphere from a slightly raised front three-quarter
  face({ animate }: CameraMoveOptions = {}): void {
    this.subject = 'head';
    const sphere = provider?.head();
    if (sphere) {
      this.orbit?.frame(this.camera, sphere, {
        azimuth: degrees(20),
        elevation: degrees(6),
        padding: 1.4,
        animate,
      });
    }
  }

  frame(sphere: WorldSphere): void {
    this.orbit?.frame(this.camera, sphere);
  }

  // Lands on a sphere that is neither the body nor the head, whole in the frame, from a preset's
  // angle. A lock would pull the target back to its own subject, so it is released
  frameFrom(sphere: WorldSphere, presetId: string): void {
    const preset = CAMERA_VIEW_PRESETS.find((entry) => entry.id === presetId);
    if (!preset) throw new Error(`[cameraViews] no preset "${presetId}"`);
    this.setLocked(false);
    // The orbit system fits the frame's height; a frame narrower than tall crops the sides first
    const aspect = this.camera.tryGetComponent(Camera3DComponent)?.getAspectRatio() ?? 1;
    this.orbit?.frame(this.camera, sphere, {
      azimuth: preset.azimuth,
      elevation: preset.elevation,
      padding: 1.1 / Math.min(aspect, 1),
      animate: false,
    });
  }

  reset(options: CameraMoveOptions = {}): void {
    this.orbit?.resetView(this.camera, options);
  }

  // An explicit orbit pose; the fields left out keep their current goal
  setPose(view: Partial<OrbitView>, options: CameraMoveOptions = {}): void {
    if (!this.orbit) return;
    // A lock rewrites the target every tick, so an explicit target releases it
    if (view.target) this.setLocked(false);
    this.orbit.setView(this.camera, view, options);
  }

  // Locked, the orbit target follows the framed subject (the focused character, or the whole
  // stage), so turning or zooming never walks it out of the middle; panning is off meanwhile
  setLocked(locked: boolean): void {
    if (!this.orbit || locked === this.isLocked()) return;
    this.orbit.setTargetLock(
      this.camera,
      locked ? () => provider?.[this.subject]()?.center : undefined,
    );
    for (const listener of this.listeners) listener();
  }

  isLocked(): boolean {
    return this.orbit?.isTargetLocked(this.camera) ?? false;
  }

  // The views move the orbit camera; another mode (a follow camera in control mode) owns the
  // camera meanwhile
  isOrbiting(): boolean {
    return this.camera.tryGetComponent(CameraControlComponent)?.getMode() === 'orbit';
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  current() {
    return this.camera
      .getComponent<CameraControlComponent>(CameraControlComponent.componentName)
      ?.getOrbitGoal();
  }
}

let installed: CameraViews | undefined;

/**
 * Create the app's camera views and bind their keys. One per app, installed by main once the
 * camera entity exists: the camera is global, like its panel, and the stages reach it here.
 */
export function installCameraViews(world: World, camera: Entity, shortcuts: boolean): CameraViews {
  installed = new CameraViews(world, camera);
  if (shortcuts) registerCameraShortcuts(installed);
  return installed;
}

export function cameraViews(): CameraViews {
  if (!installed) {
    throw new Error('[cameraViews] installCameraViews has not run');
  }
  return installed;
}

function registerCameraShortcuts(views: CameraViews): void {
  registerShortcut({
    code: 'KeyF',
    key: 'F',
    group: 'camera',
    description: { en: 'Frame the character', zh: '框住角色全身' },
    handler: () => views.focus(),
  });
  registerShortcut({
    code: 'KeyG',
    key: 'G',
    group: 'camera',
    description: { en: 'Face close-up', zh: '面部特写' },
    handler: () => views.face(),
  });
  registerShortcut({
    code: 'KeyL',
    key: 'L',
    group: 'camera',
    description: { en: 'Lock the camera on the framed character', zh: '相机锁定在框住的角色上' },
    handler: () => views.setLocked(!views.isLocked()),
  });
  registerShortcut({
    code: 'Home',
    key: 'Home',
    group: 'camera',
    description: { en: 'Reset the view', zh: '重置视角' },
    handler: () => views.reset(),
  });
  const keyed = CAMERA_VIEW_PRESETS.flatMap(({ key, ...preset }) =>
    key ? [{ key, ...preset }] : [],
  );
  const description = {
    en: `${keyed.map((preset) => preset.label.en).join(' / ')} view`,
    zh: `${keyed.map((preset) => preset.label.zh).join(' / ')}视角`,
  };
  for (const preset of keyed) {
    registerShortcut({
      code: `Digit${preset.key}`,
      key: preset.key,
      group: 'camera',
      description,
      handler: () => views.preset(preset.id),
      when: () => views.isOrbiting(),
    });
  }
}
