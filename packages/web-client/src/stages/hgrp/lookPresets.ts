import { bloomSettings } from '@renderer/webGPU/renderer/passes/BloomPass';
import {
  GRADING_PARAMS,
  type GradingSettings,
  gradingSettings,
} from '@renderer/webGPU/renderer/passes/grading';
import { withParamDefaults } from '@renderer/params/schema';
import { paramDefaults } from '@renderer/params/schema';
import {
  ATMOSPHERE_PARAMS,
  type AtmosphereParams,
  CLOUD_PARAMS,
  type CloudParams,
  EnvironmentSource,
  sceneEnvironment,
} from '@renderer/webGPU/renderer/sceneEnvironment';
import { sceneSettings } from '@renderer/webGPU/renderer/sceneSettings';
import type { HGRPLightRigSettings } from '@hgrp/render/settings';

import { untranslated, type Text } from '../../ui/i18n/text';
import { applyFloorSettings } from '../backdrop';
import { hgrpStage } from './characters';
import {
  HGRP_HDRIS,
  HGRPHdriId,
  hgrpEnvironment,
  selectHGRPEnvironment,
  setHGRPSky,
} from './environment';
import { hgrpRenderSettings } from './renderSettings';

type Rgb = [number, number, number];

// Everything about the picture that is not a character: the lighting rig the scene settings
// hold, the environment, the self-shadow and the grading of the post chain (anti-aliasing and
// sharpening are the user's preferences, ui/hgrp/preferences.ts). One look is one
// calibrated state of these, so a session's dialled-in values can be kept and compared.
export interface HGRPLook {
  lighting: {
    lightDirection: Rgb;
    lightColor: Rgb;
    lightIntensity: number;
    ambientIntensity: number;
    // null: the environment's probe tints the ambient
    ambientTint: null | { base: Rgb; skin: Rgb };
    clearColor: Rgb;
    // The whole environment: what lights the scene and whether it is the visible sky too
    environment: {
      source: EnvironmentSource;
      yaw: number;
      hdri?: HGRPHdriId;
      atmosphere?: AtmosphereParams;
      clouds?: CloudParams;
      sky?: boolean;
    };
    shadow: { enabled: boolean; strength: number; depthBias: number; normalBias: number };
    rig: { enabled: boolean; intensityScale: number; types?: HGRPLightRigSettings['types'] };
  };
  post: {
    exposure: number;
    bloom: {
      threshold: number;
      characterThreshold: number;
      characterIntensity: number;
      intensity: number;
      subtract: number;
      scatter: number;
      tint: Rgb;
      maxIterations: number;
    };
    grading: GradingSettings;
  };
}

export interface HGRPLookPreset {
  id: string;
  // A saved look's label is the user's own, the same in every language
  label: Text;
  look: HGRPLook;
  // A built-in cannot be deleted or overwritten; a saved one can
  builtin: boolean;
}

const STORAGE_KEY = 'hgrp-looks';
const LOOK_VERSION = 1;

const rgb = (color: readonly number[]): Rgb => [color[0], color[1], color[2]];

/** The look the scene is showing right now. */
export function currentLook(): HGRPLook {
  return {
    lighting: {
      lightDirection: rgb(sceneSettings.lightDirection),
      lightColor: rgb(sceneSettings.lightColor),
      lightIntensity: sceneSettings.lightIntensity,
      ambientIntensity: sceneSettings.ambientIntensity,
      ambientTint: structuredClone(sceneSettings.ambientTint),
      clearColor: rgb(sceneSettings.clearColor),
      environment: {
        source: sceneEnvironment.source,
        yaw: sceneEnvironment.yaw,
        hdri: hgrpEnvironment.hdri,
        atmosphere: structuredClone(sceneEnvironment.atmosphere),
        clouds: structuredClone(sceneEnvironment.clouds),
        sky: hgrpEnvironment.sky,
      },
      shadow: { ...sceneSettings.shadow },
      rig: {
        enabled: hgrpRenderSettings.lights.enabled,
        intensityScale: hgrpRenderSettings.lights.intensityScale,
        types: { ...hgrpRenderSettings.lights.types },
      },
    },
    post: {
      exposure: sceneSettings.exposure,
      bloom: {
        threshold: bloomSettings.threshold,
        characterThreshold: bloomSettings.characterThreshold,
        characterIntensity: bloomSettings.characterIntensity,
        intensity: bloomSettings.intensity,
        subtract: bloomSettings.subtract,
        scatter: bloomSettings.scatter,
        tint: rgb(bloomSettings.tint),
        maxIterations: bloomSettings.maxIterations,
      },
      grading: withParamDefaults(GRADING_PARAMS, gradingSettings),
    },
  };
}

/** Any part of a look. */
export interface HGRPLookPatch {
  lighting?: Partial<HGRPLook['lighting']>;
  post?: Partial<HGRPLook['post']>;
}

/** The parts of a look that are tuned apart. */
export type HGRPLookSection = 'lighting' | 'rig' | 'grading' | 'bloom';

function lookSection(look: HGRPLook, section: HGRPLookSection): HGRPLookPatch {
  switch (section) {
    case 'lighting': {
      const { lightDirection, lightColor, lightIntensity, ambientIntensity, ambientTint, shadow } =
        look.lighting;
      return {
        lighting: {
          lightDirection,
          lightColor,
          lightIntensity,
          ambientIntensity,
          ambientTint,
          shadow,
        },
      };
    }
    case 'rig':
      return { lighting: { rig: look.lighting.rig } };
    case 'grading':
      return { post: { exposure: look.post.exposure, grading: look.post.grading } };
    case 'bloom':
      return { post: { bloom: look.post.bloom } };
  }
}

/**
 * Put a look on the scene. Tolerant of a partial look (an older save): a missing field keeps
 * its current value, so a saved look never resets what it did not know about.
 */
export function applyLook(look: HGRPLookPatch): void {
  const lighting = look.lighting;
  if (lighting) {
    if (lighting.lightDirection) sceneSettings.lightDirection = rgb(lighting.lightDirection);
    if (lighting.lightColor) sceneSettings.lightColor = rgb(lighting.lightColor);
    if (isFinite(lighting.lightIntensity)) sceneSettings.lightIntensity = lighting.lightIntensity;
    if (isFinite(lighting.ambientIntensity)) {
      sceneSettings.ambientIntensity = lighting.ambientIntensity;
    }
    if (lighting.ambientTint !== undefined) {
      sceneSettings.ambientTint = structuredClone(lighting.ambientTint);
    }
    if (lighting.clearColor) {
      sceneSettings.clearColor = rgb(lighting.clearColor);
      // The floor fades into the clear color
      applyFloorSettings();
    }
    if (lighting.environment) {
      if (lighting.environment.source) sceneEnvironment.source = lighting.environment.source;
      if (isFinite(lighting.environment.yaw)) sceneEnvironment.yaw = lighting.environment.yaw;
      const hdri = lighting.environment.hdri;
      if (hdri && hdri !== hgrpEnvironment.hdri && HGRP_HDRIS.some((entry) => entry.id === hdri)) {
        void selectHGRPEnvironment(hdri);
      }
      if (lighting.environment.atmosphere) {
        Object.assign(
          sceneEnvironment.atmosphere,
          structuredClone(lighting.environment.atmosphere),
        );
      }
      if (lighting.environment.clouds) {
        Object.assign(sceneEnvironment.clouds, structuredClone(lighting.environment.clouds));
      }
      if (typeof lighting.environment.sky === 'boolean') {
        setHGRPSky({ sky: lighting.environment.sky });
      }
    }
    if (lighting.shadow) Object.assign(sceneSettings.shadow, lighting.shadow);
    if (lighting.rig) {
      if (typeof lighting.rig.enabled === 'boolean')
        hgrpRenderSettings.lights.enabled = lighting.rig.enabled;
      if (isFinite(lighting.rig.intensityScale)) {
        hgrpRenderSettings.lights.intensityScale = lighting.rig.intensityScale;
      }
      if (lighting.rig.types) Object.assign(hgrpRenderSettings.lights.types, lighting.rig.types);
    }
  }
  const post = look.post;
  if (post) {
    if (isFinite(post.exposure)) sceneSettings.exposure = post.exposure;
    if (post.bloom) {
      const { tint, ...scalars } = post.bloom;
      Object.assign(bloomSettings, scalars);
      if (tint) bloomSettings.tint = rgb(tint);
    }
    if (post.grading)
      Object.assign(gradingSettings, withParamDefaults(GRADING_PARAMS, post.grading));
  }
}

function isFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

// The built-ins are variants of the calibrated default, differing in the key light and the
// environment: the studio look is the default itself, captured at stage start so it is the
// reference whatever the session changed since. Studio lights with its HDRI and shows no sky;
// the others are outdoor times of day, each an atmosphere under its sun that both lights the
// scene and is drawn behind it in an open-air set, so the light and the visible sky cannot
// disagree. Outdoors the key light's color and intensity are the sun's outside the air; the
// atmosphere dims and colours it (sceneEnvironment.KEY_LIGHT_REFERENCE). The
// sky's level follows the ambient intensity (the shading scales the environment to it), so a
// dark look darkens its sky with its ambient.
let studio: HGRPLook | undefined;

function variant(changes: (look: HGRPLook) => void): HGRPLook {
  const look = structuredClone(studio ?? currentLook());
  changes(look);
  return look;
}

function outdoor(
  look: HGRPLook,
  atmosphere: Partial<AtmosphereParams> = {},
  clouds: Partial<CloudParams> = {},
): void {
  look.lighting.environment = {
    ...look.lighting.environment,
    source: 'procedural',
    atmosphere: { ...paramDefaults(ATMOSPHERE_PARAMS), ...atmosphere },
    clouds: { ...paramDefaults(CLOUD_PARAMS), ...clouds },
    sky: true,
  };
}

function builtinPresets(): HGRPLookPreset[] {
  studio ??= currentLook();
  const { lightIntensity, ambientIntensity } = studio.lighting;
  return [
    { id: 'studio', label: { en: 'Studio', zh: '摄影棚' }, builtin: true, look: studio },
    {
      id: 'day',
      label: { en: 'Clear day', zh: '晴天' },
      builtin: true,
      look: variant((look) => {
        look.lighting.lightDirection = [-0.433, 0.6, 0.67];
        outdoor(look);
      }),
    },
    {
      id: 'backlit',
      label: { en: 'Backlit', zh: '逆光' },
      builtin: true,
      look: variant((look) => {
        // A low late-afternoon sun behind the character, in front of the default camera
        look.lighting.lightDirection = [0.3, 0.3, -0.9];
        look.lighting.clearColor = [0.1, 0.1, 0.115];
        // Late-afternoon haze
        outdoor(look, { visibility: 30000 }, { coverage: 0.3, type: 0.75 });
      }),
    },
    {
      id: 'overcast',
      label: { en: 'Overcast', zh: '阴天' },
      builtin: true,
      look: variant((look) => {
        look.lighting.lightDirection = [-0.2, 0.9, 0.39];
        look.lighting.ambientIntensity = Math.min(1.5, ambientIntensity * 1.6);
        look.lighting.clearColor = [0.14, 0.14, 0.15];
        // Overcast as thick haze: the sun dimmed, the sky near even
        // and a low, closed layer of stratus
        outdoor(
          look,
          { visibility: 4000, aerosolAlbedo: 0.97, mieAnisotropy: 0.6 },
          { coverage: 0.9, type: 0.15, base: 900, thickness: 1200 },
        );
      }),
    },
    {
      id: 'night',
      label: { en: 'Night', zh: '夜晚' },
      builtin: true,
      look: variant((look) => {
        // Moonlight: a weak cool key, the moon its disc, and a low ambient that also keeps the
        // sky dark
        look.lighting.lightDirection = [0.6, 0.35, 0.72];
        look.lighting.lightColor = [0.7, 0.8, 1];
        look.lighting.lightIntensity = lightIntensity * 0.35;
        look.lighting.ambientIntensity = ambientIntensity * 0.25;
        look.lighting.rig.intensityScale = studio!.lighting.rig.intensityScale * 0.4;
        look.lighting.clearColor = [0.025, 0.03, 0.045];
        // The moon lights the same air as the sun would, its disc the sun's size
        outdoor(look, { sunDiameter: 0.52 });
      }),
    },
    ...characterScreenPreset(),
  ];
}

/** The look the stage opens with: the character screen's when the set has one. */
export function defaultLookId(): string {
  return hgrpStage.characterPicture ? 'characterScreen' : 'studio';
}

// The studio as the set's character screen lights and finishes it: its ambient tint, grading,
// bloom and exposure
function characterScreenPreset(): HGRPLookPreset[] {
  const picture = hgrpStage.characterPicture;
  if (!picture) return [];
  return [
    {
      id: 'characterScreen',
      label: { en: 'Character screen', zh: '角色界面' },
      builtin: true,
      look: variant((look) => {
        look.post.exposure *= 2 ** picture.exposureStops;
        look.post.grading = { ...look.post.grading, ...picture.grading };
        if (picture.bloom) Object.assign(look.post.bloom, picture.bloom);
        if (picture.ambientTint) look.lighting.ambientTint = picture.ambientTint;
      }),
    },
  ];
}

interface StoredLooks {
  version: number;
  looks: { id: string; label: string; look: HGRPLook }[];
}

function readSaved(): StoredLooks['looks'] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as StoredLooks;
    return Array.isArray(parsed.looks) ? parsed.looks : [];
  } catch (error) {
    console.warn('[lookPresets] ignoring unreadable saved looks:', error);
    return [];
  }
}

function writeSaved(looks: StoredLooks['looks']): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: LOOK_VERSION, looks }));
  } catch (error) {
    console.warn('[lookPresets] failed to save looks:', error);
  }
}

const listeners = new Set<() => void>();

export function onLookPresetsChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notify(): void {
  for (const listener of listeners) listener();
}

/** Built-ins first, then the saved looks in save order. */
export function lookPresets(): HGRPLookPreset[] {
  return [
    ...builtinPresets(),
    ...readSaved().map((entry) => ({ ...entry, label: untranslated(entry.label), builtin: false })),
  ];
}

export function applyLookPreset(id: string): boolean {
  const preset = lookPresets().find((entry) => entry.id === id);
  if (!preset) return false;
  applyLook(preset.look);
  return true;
}

/** Puts one section of the scene back to what a preset holds for it. */
export function applyLookPresetSection(id: string, section: HGRPLookSection): boolean {
  const preset = lookPresets().find((entry) => entry.id === id);
  if (!preset) return false;
  applyLook(lookSection(preset.look, section));
  return true;
}

/** Save the current look under a label; a saved look of the same label is replaced. */
export function saveLookPreset(label: string): HGRPLookPreset {
  const trimmed = label.trim() || 'Untitled';
  const id = `saved:${trimmed.toLowerCase().replace(/\s+/g, '-')}`;
  const saved = readSaved().filter((entry) => entry.id !== id);
  const entry = { id, label: trimmed, look: currentLook() };
  saved.push(entry);
  writeSaved(saved);
  notify();
  return { ...entry, label: untranslated(entry.label), builtin: false };
}

export function removeLookPreset(id: string): void {
  const saved = readSaved();
  const remaining = saved.filter((entry) => entry.id !== id);
  if (remaining.length === saved.length) return;
  writeSaved(remaining);
  notify();
}

export function exportLook(label = 'look'): void {
  const blob = new Blob(
    [JSON.stringify({ version: LOOK_VERSION, label, look: currentLook() }, null, 2)],
    {
      type: 'application/json',
    },
  );
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `hgrp-look-${label.toLowerCase().replace(/\s+/g, '-')}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

/** Pick a look file and apply it; it is also saved under the file's label. */
export function importLook(onApplied?: () => void): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json';
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as { label?: string; look?: HGRPLook };
      if (!parsed.look) throw new Error('no "look" object in the file');
      applyLook(parsed.look);
      saveLookPreset(parsed.label ?? file.name.replace(/\.json$/i, ''));
      onApplied?.();
    } catch (error) {
      console.error('[lookPresets] failed to import a look:', error);
    }
  };
  input.click();
}

/** Snapshot the defaults as the Studio look; the stage calls this once before any knob moves. */
export function captureStudioLook(): void {
  studio = currentLook();
}
