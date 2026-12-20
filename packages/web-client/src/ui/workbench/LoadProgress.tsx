import { Loader2 } from 'lucide-react';
import type { AssetLoadProgress } from '@renderer/webGPU/core/AssetLoader';
import type { ReactNode } from 'react';
import type { Messages } from '../hgrp/components/messages';

/** A load as the model loader reports it, and a stage's setting up of what it loaded after. */
export interface LoadProgress extends Omit<AssetLoadProgress, 'phase'> {
  phase: AssetLoadProgress['phase'] | 'setup';
}

export function megabytes(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

// Determinate while bytes are counted; once everything is in, the remaining steps have no
// measurable size and the bar sweeps instead
export function loadFraction(progress: LoadProgress): number | undefined {
  if (progress.phase !== 'download') return undefined;
  return progress.total > 0 ? Math.min(1, progress.loaded / progress.total) : 0;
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
