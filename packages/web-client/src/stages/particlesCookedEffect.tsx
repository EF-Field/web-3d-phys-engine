import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { ParticleEffectComponent } from '@ecs/components/rendering/ParticleEffectComponent';
import { ParticleRenderComponent } from '@ecs/components/rendering/ParticleRenderComponent';
import { Entity } from '@ecs/core/ecs/Entity';
import { World } from '@ecs/core/ecs/World';
import { openBuildHGRPAssets } from '../app/hgrpAssetSet';
import type { PackSourcePool } from '../app/buildPackServices';
import type { VfxCurve, VfxEffect } from '@renderer/assets/vfx/types';
import { Button } from '@radix-ui/themes';
import { useFrameTick } from '../ui/useFrameTick';
import { SelectField, SliderField, SwitchField } from '../ui/workbench/ControlFields';
import {
  createVfxLibrary,
  listVfxEffects,
  loadVfxEffect,
  type VfxLibrary,
  type VfxMaterialReport,
} from '@hgrp/assets/vfxLibrary';

// The particles page's "Cooked effect" section: one effect of the cooked library
// (`<hgrp root>/_vfx/`, loaded by hgrp assets/vfxLibrary.ts as the HGRP stage loads it), played by the
// real ParticleEffectComponent + ParticleSimulationSystem on a free clock, with what its
// materials could not take on listed.

export const DEFAULT_COOKED_EFFECT = 'P_laevat_relax_sp_01_ui';

export interface CookedEffectReport extends VfxMaterialReport {
  systems: number;
  drawn: number;
  inactive: number;
  noRenderer: number; // render mode 'none'
  unresolved: number; // material or particle mesh not mapped
}

// Module scope: the debug tab is rebuilt whenever it is shown, the state must survive it
const cooked = {
  library: undefined as VfxLibrary | undefined,
  effects: [] as string[],
  error: '',
  effect: DEFAULT_COOKED_EFFECT,
  entity: undefined as Entity | undefined,
  report: undefined as CookedEffectReport | undefined,
  span: 10,
  loading: false,
};

/**
 * Places the effect entity and starts the default effect. Without an asset manifest (no
 * `assets/hgrp/` checkout) the section stays empty and says why in the tab.
 */
export async function createCookedEffect(
  world: World,
  position: [number, number, number],
  workers: PackSourcePool,
) {
  const entity = world.createEntity('object');
  entity.setLabel('particles_cooked_effect');
  entity.addComponent(world.createComponent(Transform3DComponent, { position }));
  world.addEntity(entity);
  cooked.entity = entity;
  try {
    cooked.library = await fetchCookedLibrary(workers);
    cooked.effects = await listVfxEffects(cooked.library);
    if (!cooked.effects.includes(cooked.effect)) {
      cooked.effect = cooked.effects[0] ?? '';
    }
    if (cooked.effect) await playCookedEffect(world, cooked.effect);
  } catch (error) {
    cooked.error = String(error);
    console.warn('[particles] cooked effect library unavailable:', error);
  }
}

export function setCookedEffectVisible(visible: boolean): void {
  const entity = cooked.entity;
  const render = entity?.tryGetComponent(ParticleRenderComponent);
  if (render) render.visible = visible;
}

async function fetchCookedLibrary(workers: PackSourcePool): Promise<VfxLibrary> {
  return createVfxLibrary((await openBuildHGRPAssets(workers)).vfxSource());
}

/** Loads `name` and plays it from time 0 on the section's entity, replacing what played. */
export async function playCookedEffect(world: World, name: string): Promise<void> {
  const { library, entity } = cooked;
  if (!library || !entity) return;
  cooked.loading = true;
  try {
    const { effect, resources, materials } = await loadVfxEffect(library, name);

    const fx = entity.tryGetComponent(ParticleEffectComponent);
    if (fx) {
      // Same entity, so the batch keys (`<entity>:<system>`) and their GPU buffers are reused
      fx.effect = effect;
      fx.resources = resources;
      fx.elapsed = 0;
      fx.stopEmittingAt = undefined;
      fx.finished = false;
      fx.simulation = undefined;
    } else {
      entity.addComponent(
        world.createComponent(ParticleEffectComponent, {
          effect,
          resources,
          clock: { kind: 'free', paused: false },
        }),
      );
      entity.addComponent(
        world.createComponent<ParticleRenderComponent, typeof ParticleRenderComponent>(
          ParticleRenderComponent,
          {},
        ),
      );
    }
    cooked.effect = name;
    cooked.span = effectSpan(effect);
    cooked.report = {
      systems: effect.systems.length,
      drawn: 0,
      inactive: 0,
      noRenderer: effect.systems.filter((s) => s.renderer.mode === 'none').length,
      unresolved: 0,
      ...materials,
    };
  } finally {
    cooked.loading = false;
  }
}

function curveMax(curve: VfxCurve): number {
  switch (curve.kind) {
    case 'const':
      return curve.value;
    case 'randomConst':
      return Math.max(curve.min, curve.max);
    case 'curve':
      return Math.max(...curve.samples) * curve.scale;
    case 'randomCurve':
      return Math.max(...curve.min, ...curve.max) * curve.scale;
  }
}

// The effect time by which every system has finished its first cycle and its last particle has
// died: the scrubber's range (a looping system keeps going past it)
function effectSpan(effect: VfxEffect): number {
  let span = effect.logic?.duration ?? 0;
  for (const system of effect.systems) {
    const end = curveMax(system.startDelay) + system.duration + curveMax(system.startLifetime);
    span = Math.max(span, end);
  }
  return Math.ceil(Math.max(span, 1));
}

function effectComponent(): ParticleEffectComponent | undefined {
  const entity = cooked.entity;
  return entity?.tryGetComponent(ParticleEffectComponent);
}

/** The section's controls and read-outs, shown by the page's debug tab. */
export function CookedEffectFields({ world }: { world: World }) {
  // The simulation's counts and the playhead move on their own
  const bump = useFrameTick();
  const library = cooked.library;
  if (!library) return <div className="hgrp-readout-pill">{cooked.error}</div>;

  const fx = effectComponent();
  const paused = fx?.clock.kind === 'free' ? Boolean(fx.clock.paused) : false;
  const stats = readStats();
  return (
    <div className="hgrp-field-list">
      <SelectField
        label="effect"
        value={cooked.effect}
        options={cooked.effects.map((name) => ({ value: name, label: name }))}
        onValueChange={(name) => {
          if (name === cooked.effect || cooked.loading) return;
          void playCookedEffect(world, name).catch((error) =>
            console.error(`[particles] ${name}:`, error),
          );
        }}
      />
      <div className="hgrp-action-grid">
        <Button
          size="1"
          variant="soft"
          onClick={() => {
            const current = effectComponent();
            if (!current) return;
            current.stopEmittingAt = undefined;
            current.elapsed = 0;
          }}
        >
          Restart
        </Button>
        {/* Stops the effect as its spawner would: emission ends and its end clips play */}
        <Button size="1" variant="soft" onClick={() => effectComponent()?.stopEmitting()}>
          Stop
        </Button>
      </div>
      <SwitchField
        label="pause"
        checked={paused}
        onCheckedChange={(value) => {
          if (fx?.clock.kind === 'free') fx.clock.paused = value;
          bump();
        }}
      />
      <SliderField
        label="time"
        value={fx?.elapsed ?? 0}
        min={0}
        max={cooked.span}
        step={0.01}
        onChange={(value) => {
          if (fx) fx.elapsed = value;
          bump();
        }}
      />
      {stats.map(([label, value]) => (
        <div key={label} className="hgrp-readout-pill" style={{ whiteSpace: 'pre-wrap' }}>
          {label}: {value}
        </div>
      ))}
    </div>
  );
}

function readStats(): [string, string | number][] {
  const simulation = effectComponent()?.simulation;
  const report = cooked.report;
  if (!simulation || !report) return [];
  report.drawn = simulation.systems.filter((s) => s.batches.length > 0 || s.trailBatch).length;
  report.inactive = simulation.skipped.inactiveSystems;
  report.unresolved = simulation.skipped.unresolvedRenderers;
  const s = simulation.skipped;
  return [
    ['live (simulated)', simulation.systems.reduce((n, sys) => n + sys.simulation.count, 0)],
    [
      'live (drawn)',
      simulation.batches.reduce((n, b) => n + (b.mode === 'trail' ? 0 : b.count), 0),
    ],
    [
      'systems',
      `${report.drawn}/${report.systems} drawn · ${report.inactive} inactive · ` +
        `${report.noRenderer} no renderer · ${report.unresolved} unresolved`,
    ],
    [
      'sim skipped',
      `subEmitters ${s.subEmitters} · meshShapes w/o data ${s.meshShapesWithoutData}`,
    ],
    ['stand-in (no particle shader)', report.standInMaterials.join('\n') || 'none'],
    ['unmapped materials', report.unmappedMaterials.join('\n') || 'none'],
    ['missing textures', report.missingTextures.join('\n') || 'none'],
    ['mesh renderers (not drawn)', report.undrawnMeshRenderers.join('\n') || 'none'],
  ];
}
