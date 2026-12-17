// What the user has the workbench do every time: kept across visits, whatever scene or look is
// up. The values here are the authority and are written through to the engine's settings objects
// (`WRITERS`); no look or stage writes those fields. What belongs to the picture of the moment is
// the inspector's, and goes with a look.

import { firstPersonSettings } from '@ecs/systems/rendering/firstPerson';
import { ultimateShowSettings } from '@ecs/systems/rendering/visibility';
import type { Camera3DComponent } from '@ecs/components/rendering/camera/Camera3DComponent';
import type { CameraControlComponent } from '@ecs/components/rendering/camera/CameraControlComponent';
import { HGRP_PASS_PARAMS } from '@hgrp/render/settings';
import {
  paramDefaults,
  type ParamDefinition,
  type ParamSchema,
  type ParamValues,
} from '@renderer/params/schema';
import { sharpenSettings } from '@renderer/webGPU/renderer/passes/SharpenPass';
import { taaSettings } from '@renderer/webGPU/renderer/passes/TAAPass';
import { sceneSettings } from '@renderer/webGPU/renderer/sceneSettings';
import { createStore } from 'zustand/vanilla';
import { hgrpRenderSettings } from '../../stages/hgrp/renderSettings';
import { CAMERA_HANDLING_PARAMS } from '../camera/handling';

const IMAGE_PARAMS = {
  antiAliasing: {
    type: 'enum',
    options: ['off', 'fxaa', 'taa', 'taa+fxaa'],
    default: sceneSettings.antiAliasing,
  },
  taaBlend: { type: 'f32', default: taaSettings.blend, min: 0.02, max: 0.5, step: 0.01 },
  sharpen: { type: 'bool', default: sharpenSettings.enabled },
  sharpenAmount: { type: 'f32', default: sharpenSettings.amount, min: 0, max: 2, step: 0.01 },
  sharpenRadius: { type: 'f32', default: sharpenSettings.radius, min: 0.5, max: 3, step: 0.05 },
  sharpenThreshold: {
    type: 'f32',
    default: sharpenSettings.threshold,
    min: 0,
    max: 0.1,
    step: 0.001,
  },
  sharpenTaps: {
    type: 'enum',
    options: ['1', '2', '4'],
    default: `${sharpenSettings.taps}`,
  },
} as const satisfies ParamSchema;

const CONTROL_PARAMS = {
  // Whether an ultimate's show keeps the squad in view (the game hides it with the level)
  ultimateShowsSquad: { type: 'bool', default: ultimateShowSettings.showSquad },
  // Vertical, degrees
  firstPersonFov: { type: 'f32', default: firstPersonSettings.fov, min: 35, max: 90, step: 1 },
} as const satisfies ParamSchema;

export const PREFERENCES = {
  image: IMAGE_PARAMS,
  passes: HGRP_PASS_PARAMS,
  camera: CAMERA_HANDLING_PARAMS,
  control: CONTROL_PARAMS,
} as const;

export type PreferenceGroup = keyof typeof PREFERENCES;
export type PreferenceState = {
  [G in PreferenceGroup]: ParamValues<(typeof PREFERENCES)[G]>;
};

const GROUPS = Object.keys(PREFERENCES) as PreferenceGroup[];

interface PreferenceCamera {
  control: CameraControlComponent;
  camera: Camera3DComponent;
}

let activeCamera: () => PreferenceCamera | undefined = () => undefined;

const WRITERS: { [G in PreferenceGroup]: (values: PreferenceState[G]) => void } = {
  image: (values) => {
    sceneSettings.antiAliasing = values.antiAliasing;
    taaSettings.blend = values.taaBlend;
    sharpenSettings.enabled = values.sharpen;
    sharpenSettings.amount = values.sharpenAmount;
    sharpenSettings.radius = values.sharpenRadius;
    sharpenSettings.threshold = values.sharpenThreshold;
    sharpenSettings.taps = Number(values.sharpenTaps) as 1 | 2 | 4;
  },
  passes: (values) => Object.assign(hgrpRenderSettings, values),
  camera: ({ near, far, ...handling }) => {
    const active = activeCamera();
    if (!active) return;
    const orbit = active.control.getOrbitConfig();
    if (orbit) active.control.updateConfig({ orbit: { ...orbit, ...handling } });
    active.camera.near = near;
    active.camera.far = far;
  },
  control: (values) => {
    ultimateShowSettings.showSquad = values.ultimateShowsSquad;
    firstPersonSettings.fov = values.firstPersonFov;
  },
};

const STORAGE_KEY = 'hgrp-preferences';

// Only what the user changed is stored, so a default that changes reaches everyone who left it
type StoredPreferences = { [group: string]: Record<string, unknown> | undefined };

function isValid(definition: ParamDefinition, value: unknown): boolean {
  if (definition.type === 'enum') return definition.options.includes(value as string);
  if (definition.type === 'f32') return typeof value === 'number' && Number.isFinite(value);
  return typeof value === typeof definition.default;
}

function readStored(): StoredPreferences {
  try {
    return (JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') ?? {}) as StoredPreferences;
  } catch {
    return {};
  }
}

function writeStored(state: PreferenceState): void {
  const changed: StoredPreferences = {};
  for (const group of GROUPS) {
    const schema: ParamSchema = PREFERENCES[group];
    changed[group] = Object.fromEntries(
      Object.entries(state[group]).filter(([name, value]) => value !== schema[name].default),
    );
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(changed));
  } catch {
    // storage unavailable: the preferences hold for the session
  }
}

function defaults(): PreferenceState {
  return {
    image: paramDefaults(PREFERENCES.image),
    passes: paramDefaults(PREFERENCES.passes),
    camera: paramDefaults(PREFERENCES.camera),
    control: paramDefaults(PREFERENCES.control),
  };
}

export const preferences = createStore<PreferenceState>()(defaults);

function write<G extends PreferenceGroup>(group: G): void {
  WRITERS[group](preferences.getState()[group]);
}

/** Reads what is kept and puts it in effect; `camera` finds the camera its group is for. */
export function connectPreferences(camera: () => PreferenceCamera | undefined): void {
  activeCamera = camera;
  const stored = readStored();
  const state = defaults();
  for (const group of GROUPS) {
    for (const [name, definition] of Object.entries(PREFERENCES[group] as ParamSchema)) {
      const value = stored[group]?.[name];
      if (isValid(definition, value)) Object.assign(state[group], { [name]: value });
    }
  }
  preferences.setState(state);
  for (const group of GROUPS) write(group);
}

export function setPreference(group: PreferenceGroup, name: string, value: unknown): void {
  const state = preferences.getState();
  preferences.setState({ [group]: { ...state[group], [name]: value } });
  writeStored(preferences.getState());
  write(group);
}

export function resetPreferences(group: PreferenceGroup): void {
  preferences.setState({ [group]: defaults()[group] });
  writeStored(preferences.getState());
  write(group);
}
