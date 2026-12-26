import { Loader2, TriangleAlert } from 'lucide-react';
import type { AssetLoadProgress } from '@renderer/webGPU/core/AssetLoader';
import type { ReactNode } from 'react';
import { useStore } from 'zustand';
import { bootStatus, isBooted } from '../../app/bootStatus';
import { wardrobeLoads } from '../../stages/wardrobeLoad';
import { type Messages, useMessages } from '../hgrp/components/messages';
import { GPUFailureDialog, gpuFailureText } from './GPUFailureDialog';
import { setLoadFraction, type SetProgress } from './setProgress';

/** A load as the model loader reports it, and a stage's setting up of what it loaded after. */
export interface LoadProgress extends Omit<AssetLoadProgress, 'phase'> {
  phase: AssetLoadProgress['phase'] | 'setup';
}

export function megabytes(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

// Determinate while bytes are counted; once everything is in, the remaining steps have no
// measurable size and the bar sweeps instead. `total` holds only the files whose size has arrived,
// most of them small ones told of once whole, so the bytes alone read as done from the first file on:
// the files still to come hold the figure back
export function loadFraction(progress: LoadProgress): number | undefined {
  if (progress.phase !== 'download') return undefined;
  const { loaded, total, files, filesDone } = progress;
  if (total === 0) return 0;
  const bytes = Math.min(1, loaded / total);
  return Math.min(bytes, (filesDone + bytes) / Math.max(1, files));
}

export function loadPhaseText(progress: LoadProgress, t: Messages['load']): string {
  switch (progress.phase) {
    case 'download':
      return t.download(
        megabytes(progress.loaded),
        megabytes(progress.total),
        progress.filesDone,
        progress.files,
      );
    case 'processing':
      return t.processing(megabytes(progress.total));
    case 'setup':
      return t.setup;
  }
}

/** How much of 1 is done; undefined, what is left cannot be told, and the bar sweeps. */
export function ProgressBar({ value }: { value: number | undefined }) {
  return (
    <div className={`hgrp-load-bar${value === undefined ? ' indeterminate' : ''}`}>
      <div
        className="hgrp-load-bar-fill"
        style={value === undefined ? undefined : { width: `${value * 100}%` }}
      />
    </div>
  );
}

/** One load in the stack under the top bar: what loads, its bar, and lines of detail. */
export function LoadCard({
  label,
  value,
  details,
}: {
  label: string;
  value: number | undefined;
  details?: ReactNode;
}) {
  return (
    <div className="hgrp-load-toast hgrp-glass-panel">
      <div className="hgrp-load-toast-row">
        <Loader2 size={13} className="hgrp-spin" />
        <span className="hgrp-load-toast-name">{label}</span>
        {value !== undefined && (
          <span className="hgrp-mono hgrp-load-toast-pct">{Math.round(value * 100)}%</span>
        )}
      </div>
      <ProgressBar value={value} />
      {details}
    </div>
  );
}

/** What the page is still opening its stage with, or why the stage will not open. */
export function BootCard() {
  const { renderer, assets, error, gpuFailure } = useStore(bootStatus);
  const t = useMessages().load;
  if (error) {
    return (
      <div className="hgrp-load-toast hgrp-glass-panel" role="alert">
        <div className="hgrp-load-toast-row">
          <TriangleAlert size={13} />
          <span className="hgrp-load-toast-name">
            {gpuFailure ? gpuFailureText(gpuFailure, t.gpu).title : t.stageFailed}
          </span>
        </div>
        <LoadDetail>{error}</LoadDetail>
        {gpuFailure && <GPUFailureDialog reason={gpuFailure} error={error} />}
      </div>
    );
  }
  if (renderer && assets) return null;
  const step = (name: string, done: boolean) => `${name} · ${done ? t.stepDone : t.stepRunning}`;
  return (
    <LoadCard
      label={t.openingStage}
      value={undefined}
      details={
        <>
          <LoadDetail>{step(t.renderer, renderer)}</LoadDetail>
          <LoadDetail>{step(t.assetSet, assets)}</LoadDetail>
        </>
      }
    />
  );
}

/** Whether the stage is still opening: there is nothing yet to pick from. */
export function useBooting(): boolean {
  return !useStore(bootStatus, (state) => isBooted(state) || state.error !== '');
}

/** The set (a scene) being put on the stage; without progress, the bar sweeps. */
export function SetLoadCard({ name, progress }: { name: string; progress?: SetProgress }) {
  const t = useMessages().load;
  return (
    <LoadCard
      label={t.loading(name)}
      value={progress && setLoadFraction(progress)}
      details={
        <LoadDetail>
          {progress
            ? t.download(
                megabytes(progress.loadedBytes),
                megabytes(progress.totalBytes),
                progress.done,
                progress.total,
              )
            : t.preparingSet}
        </LoadDetail>
      }
    />
  );
}

/** A card for each character whose change of clothes is loading; `nameOf` by the id it loads under. */
export function WardrobeLoadCards({ nameOf }: { nameOf: (id: string) => string }) {
  const loads = useStore(wardrobeLoads);
  const t = useMessages().load;
  return Object.entries(loads).map(([id, progress]) => (
    <LoadCard
      key={id}
      label={t.dressing(nameOf(id))}
      value={loadFraction(progress)}
      details={
        <LoadDetail>
          {progress.phase === 'download' ? loadPhaseText(progress, t) : t.preparingSet}
        </LoadDetail>
      }
    />
  ));
}

/** The stack of load cards under the top bar. */
export function LoadStack({ children }: { children: ReactNode }) {
  return (
    <div className="hgrp-load-toast-wrap" role="status" aria-live="polite">
      {children}
    </div>
  );
}

export function LoadDetail({ children }: { children: ReactNode }) {
  return <span className="hgrp-mono hgrp-load-toast-detail">{children}</span>;
}

export function LoadBar({ progress }: { progress: LoadProgress }) {
  return <ProgressBar value={loadFraction(progress)} />;
}
