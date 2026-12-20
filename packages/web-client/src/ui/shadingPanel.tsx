import { globalContainer, ServiceTokens } from '@renderer/webGPU/core/decorators/DIContainer';
import {
  PMX_SHADING_PARAM_SCHEMA,
  PMX_SHADING_SCHEMA_VERSION,
  ShadingParamsManager,
} from '@renderer/webGPU/core/ShadingParamsManager';
import { Button } from '@radix-ui/themes';
import { useState } from 'react';
import type { DebugTab } from './debugPanel';
import { SliderField } from './hgrp/components/ControlFields';
import preset from '../presets/pmx-shading.json';

const STORAGE_KEY = 'pmx-shading-params';

interface ShadingPreset {
  schemaVersion: number;
  values: Record<string, number>;
}

// Layered value resolution: schema defaults <- tracked preset (the committed look)
// <- localStorage (per-browser WIP overlay). The preset file is the source of truth;
// localStorage only carries uncommitted tweaks across reloads.
function loadInitialValues(): Record<string, number> {
  const values: Record<string, number> = {};
  for (const def of PMX_SHADING_PARAM_SCHEMA) {
    values[def.key] = def.default;
  }
  mergePreset(values, preset as ShadingPreset, 'preset file');
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) {
      mergePreset(values, JSON.parse(stored) as ShadingPreset, 'localStorage');
    }
  } catch (error) {
    console.warn('[shadingPanel] Ignoring unreadable localStorage state:', error);
  }
  return values;
}

function mergePreset(target: Record<string, number>, source: ShadingPreset, origin: string): void {
  if (!source || typeof source !== 'object' || typeof source.values !== 'object') {
    console.warn(`[shadingPanel] ${origin} has no values object, skipped`);
    return;
  }
  if (source.schemaVersion !== PMX_SHADING_SCHEMA_VERSION) {
    console.warn(
      `[shadingPanel] ${origin} schemaVersion ${source.schemaVersion} != ${PMX_SHADING_SCHEMA_VERSION}, merging tolerantly`,
    );
  }
  for (const [key, value] of Object.entries(source.values)) {
    if (!(key in target)) {
      console.warn(`[shadingPanel] ${origin}: unknown param "${key}" dropped`);
      continue;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      console.warn(`[shadingPanel] ${origin}: non-numeric value for "${key}" dropped`);
      continue;
    }
    target[key] = value;
  }
}

function saveToLocalStorage(values: Record<string, number>): void {
  try {
    const state: ShadingPreset = { schemaVersion: PMX_SHADING_SCHEMA_VERSION, values };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (error) {
    console.warn('[shadingPanel] Failed to persist to localStorage:', error);
  }
}

function exportPreset(values: Record<string, number>): void {
  const state: ShadingPreset = { schemaVersion: PMX_SHADING_SCHEMA_VERSION, values };
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'pmx-shading.json';
  anchor.click();
  URL.revokeObjectURL(url);
}

function importPreset(onLoaded: (imported: ShadingPreset) => void): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json';
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      onLoaded(JSON.parse(await file.text()) as ShadingPreset);
    } catch (error) {
      console.error('[shadingPanel] Failed to import preset:', error);
    }
  };
  input.click();
}

/**
 * The PMX shading tuning tab. Registered after game.initialize(), so the renderer's DI container
 * holds the ShadingParamsManager instance.
 */
export function createPMXShadingTab(): DebugTab {
  return { id: 'pmx-shading', label: 'PMX', render: () => <ShadingFields /> };
}

// The tab unmounts whenever it goes off screen; the values outlive it
let values: Record<string, number> | undefined;

function ShadingFields() {
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  const manager = globalContainer.resolve<ShadingParamsManager>(
    ServiceTokens.SHADING_PARAMS_MANAGER,
  );
  if (!values) {
    values = loadInitialValues();
    manager.setParams(values);
  }
  const current = values;

  const applyAll = () => {
    manager.setParams(current);
    saveToLocalStorage(current);
    bump();
  };

  const resetToPreset = () => {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // storage unavailable — reset still applies in-memory
    }
    for (const def of PMX_SHADING_PARAM_SCHEMA) {
      current[def.key] = def.default;
    }
    mergePreset(current, preset as ShadingPreset, 'preset file');
    manager.setParams(current);
    bump();
  };

  return (
    <div className="hgrp-field-list">
      {PMX_SHADING_PARAM_SCHEMA.map((def) => (
        <SliderField
          key={def.key}
          label={def.label}
          value={current[def.key]}
          min={def.min}
          max={def.max}
          step={def.step}
          onChange={(value) => {
            current[def.key] = value;
            manager.setParam(def.key, value);
            saveToLocalStorage(current);
            bump();
          }}
        />
      ))}
      <div className="hgrp-action-grid">
        <Button size="1" variant="soft" onClick={() => exportPreset(current)}>
          Export JSON
        </Button>
        <Button
          size="1"
          variant="soft"
          onClick={() =>
            importPreset((imported) => {
              mergePreset(current, imported, 'imported file');
              applyAll();
            })
          }
        >
          Import JSON
        </Button>
        <Button size="1" variant="soft" color="gray" onClick={resetToPreset}>
          Reset to preset
        </Button>
      </div>
    </div>
  );
}
