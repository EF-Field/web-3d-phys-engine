import { type DownloadMeter, meterDownloads } from '@renderer/assets/download';
import type { AssetLoadProgress } from '@renderer/webGPU/core/AssetLoader';
import { createStore } from 'zustand/vanilla';

/** How far each change of clothes on stage is with loading, by the character it is of. */
export const wardrobeLoads = createStore<Readonly<Record<string, AssetLoadProgress>>>()(() => ({}));

// A change of what is loaded already is drawn sooner than this: a card for it would only flash
const SHOWN_AFTER_MS = 150;

interface Changes {
  meter: DownloadMeter;
  // Those under way: one overtaken by the next still loads
  running: number;
  shown: boolean;
}

const changing = new Map<string, Changes>();
let frame = 0;

// Every chunk received reports; the display needs at most one update per frame
function scheduleRefresh(): void {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const shown = [...changing].filter(([, changes]) => changes.shown);
    wardrobeLoads.setState(
      Object.fromEntries(
        shown.map(([id, { meter }]) => [
          id,
          { ...meter.progress(), phase: meter.active > 0 ? 'download' : 'processing' },
        ]),
      ),
      true,
    );
  });
}

/** Runs `change`, a change of clothes of the character `id`, with its load in `wardrobeLoads`. */
export async function trackWardrobeLoad<T>(id: string, change: () => Promise<T>): Promise<T> {
  const changes = changing.get(id) ?? {
    meter: meterDownloads(scheduleRefresh),
    running: 0,
    shown: false,
  };
  changing.set(id, changes);
  changes.running++;
  const show = setTimeout(() => {
    changes.shown = true;
    scheduleRefresh();
  }, SHOWN_AFTER_MS);
  try {
    return await change();
  } finally {
    clearTimeout(show);
    if (--changes.running === 0) {
      changes.meter.close();
      changing.delete(id);
      scheduleRefresh();
    }
  }
}
