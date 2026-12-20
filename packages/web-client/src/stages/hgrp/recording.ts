import type { World } from '@ecs/core/ecs/World';
import { sceneEnvironment } from '@renderer/webGPU/renderer/sceneEnvironment';
import { readReplay, takePendingCapture } from '../../capture/logs';
import { cameraViews } from '../../ui/camera/views';
import { workbench } from '../../ui/hgrp/store';
import { requestHGRPScene } from './automation';
import { hgrpOnStage, hgrpStage } from './characters';
import { hgrpControlled } from './control';
import { hgrpEnvironment } from './environment';
import { hgrpLightRig } from './lightPage';
import type { HGRPSceneRequest } from './sceneRequest';
import { hgrpScenery } from './scenery';

// A recorded run starts from a fresh load of the page with a scene request applied, and so does
// its playing: the world's state at the start is then what the request and the loading make,
// the same both times (the world's time held meanwhile, ReplaySession.hold). The page is loaded
// again with `capture=1`; what it is to do then waits in the page's database (capture/logs.ts).

const CAPTURE_PARAM = 'capture';
const DEGREES = Math.PI / 180;

/** What the stage shows now as a scene request: what a recording made now starts from. */
export function currentHGRPSceneRequest(): HGRPSceneRequest {
  const controlled = hgrpControlled();
  const characters = hgrpStage.characters.filter(hgrpOnStage);
  // The first is the focused one
  const lead = controlled?.character;
  const ordered = lead
    ? [lead, ...characters.filter((character) => character !== lead)]
    : characters;
  const pose = cameraViews().current();
  const locked = cameraViews().isLocked();
  return {
    characters: ordered.map((character) => character.label),
    scale: hgrpStage.globalScale,
    scenery: hgrpScenery.getState().selected,
    sceneryVariant: hgrpScenery.getState().variant,
    look: workbench.getState().activeLookId,
    ...(sceneEnvironment.source === 'hdri' && { hdri: hgrpEnvironment.hdri }),
    page: hgrpLightRig.page,
    ...(pose && {
      camera: {
        azimuth: pose.azimuth / DEGREES,
        elevation: pose.elevation / DEGREES,
        distance: pose.distance,
        // A target releases the lock, which keeps its own
        ...(!locked && { target: [...pose.target] as [number, number, number] }),
      },
    }),
    ...(controlled && {
      control: { character: controlled.character.label, bodyType: controlled.bodyType },
    }),
  };
}

/** A label for a run starting from `request`: who is on stage. */
export function hgrpRequestLabel(request: HGRPSceneRequest): string {
  return request.characters?.join(', ') || '—';
}

/** Loads the page again to take up `capture`'s pending work (setPendingCapture first). */
export function reloadForCapture(): void {
  const url = new URL(window.location.href);
  // The start is the pending capture's request alone, not the URL's
  for (const key of [...url.searchParams.keys()]) {
    if (key !== 'stage') url.searchParams.delete(key);
  }
  url.searchParams.set(CAPTURE_PARAM, '1');
  window.location.assign(url);
}

export type HGRPCaptureBoot =
  | { kind: 'record'; start: HGRPSceneRequest; seed: number; label: string }
  | { kind: 'replay'; id: string };

/**
 * On a page loaded for a capture, holds the world's time from the first frame and, once the
 * page's own request is on screen, applies the pending capture's start and hands it to
 * `begin` (with the time still held: `begin` starts the recording at once, with no step between,
 * or prepares the playing, which settles the channels itself). Resolves at
 * once on any other load.
 */
export async function bootHGRPCapture(
  world: World,
  ready: Promise<void>,
  begin: (boot: HGRPCaptureBoot) => void,
  starting: () => void,
): Promise<void> {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(CAPTURE_PARAM)) return;
  world.replay.hold();
  starting();
  // A reload of this page is an ordinary one
  url.searchParams.delete(CAPTURE_PARAM);
  history.replaceState(history.state, '', url);
  try {
    await ready;
    const pending = await takePendingCapture();
    if (!pending) {
      world.replay.release();
      throw new Error('[capture] the page was loaded for a capture, but none is pending');
    }
    if (pending.kind === 'record') {
      const start = pending.start as HGRPSceneRequest;
      await requestHGRPScene(world, start);
      await world.replay.settleChannels();
      begin({ kind: 'record', start, seed: pending.seed, label: pending.label });
    } else {
      const log = await readReplay(pending.id);
      await requestHGRPScene(world, log.start as HGRPSceneRequest);
      begin({ kind: 'replay', id: pending.id });
    }
  } catch (error) {
    world.replay.release();
    throw error;
  }
}
