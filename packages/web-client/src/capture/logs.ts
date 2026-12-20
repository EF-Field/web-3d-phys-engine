import { createStore, del, get, set } from 'idb-keyval';
import type { ReplayLog } from '@ecs/core/replay/ReplaySession';
import { replayDuration } from './replay';

/** A recorded run as the export panel lists it; the log itself is read when it is played. */
export interface StoredReplay {
  id: string;
  /** When it was recorded, ms since the epoch */
  recordedAt: number;
  /** Seconds it lasts */
  duration: number;
  entries: number;
  /** Who is on stage, as the start names them */
  label: string;
}

/**
 * What the page is to do once it has loaded again: record from a start, or play a log. A
 * recording and its playing both start from a fresh load of the page, the start applied with the
 * world's time held, so they start from the same state (ReplaySession.hold).
 */
export type PendingCapture =
  | { kind: 'record'; start: unknown; seed: number; label: string }
  | { kind: 'replay'; id: string };

// The page's own database: logs outlive a reload and a closed tab
const store = createStore('capture', 'replays');
const INDEX = 'index';
const PENDING = 'pending';

export async function listReplays(): Promise<StoredReplay[]> {
  return (await get<StoredReplay[]>(INDEX, store)) ?? [];
}

export async function saveReplay(log: ReplayLog, label: string): Promise<StoredReplay> {
  const entry: StoredReplay = {
    id: `replay-${Date.now().toString(36)}`,
    recordedAt: Date.now(),
    duration: replayDuration(log),
    entries: log.entries.length,
    label,
  };
  await set(entry.id, log, store);
  await set(INDEX, [entry, ...(await listReplays())], store);
  return entry;
}

export async function readReplay(id: string): Promise<ReplayLog> {
  const log = await get<ReplayLog>(id, store);
  if (!log) throw new Error(`[capture] no recorded run "${id}"`);
  return log;
}

export async function removeReplay(id: string): Promise<void> {
  await del(id, store);
  await set(
    INDEX,
    (await listReplays()).filter((entry) => entry.id !== id),
    store,
  );
}

export function setPendingCapture(pending: PendingCapture): Promise<void> {
  return set(PENDING, pending, store);
}

/** The pending capture, taken: a reload after it does not start it again. */
export async function takePendingCapture(): Promise<PendingCapture | undefined> {
  const pending = await get<PendingCapture>(PENDING, store);
  if (pending) await del(PENDING, store);
  return pending;
}
