import { lineAt } from '@animation/cutscene/evaluate';
import {
  endHGRPCutscene,
  hgrpCutscenes,
  type HGRPCutscenesState,
  hgrpCutsceneTime,
  openHGRPCutscene,
} from '../../stages/hgrp/cutscene';
import { mountSubtitles, type Subtitles } from '../cutscene/subtitles';
import { registerShortcut } from '../shortcuts';
import { closeEditor, editor } from './editor';
import { frameSampleStore } from './frameSample';
import { workbench } from './store';
import { getWorkbenchWorld } from '../workbench/world';

/** The cutscene's time, sampled each frame while shown. */
export const cutsceneTime = frameSampleStore(hgrpCutsceneTime);

/** Whether a cutscene has the stage, or is being loaded to take it. */
export const hasStage = ({ opening, shown }: HGRPCutscenesState): boolean =>
  opening !== undefined || shown !== undefined;

let last: string | undefined;

/** The cutscene last asked for here. */
export const lastCutscene = (): string | undefined => last;

export function openCutscene(id: string): void {
  const world = getWorkbenchWorld();
  if (!world) return;
  // The editor poses its character, which may be an actor
  if (editor.getState().open) closeEditor();
  last = id;
  void openHGRPCutscene(world, id, { level: workbench.getState().layout.cutsceneLevels });
}

export function closeCutscene(): void {
  const world = getWorkbenchWorld();
  if (world) endHGRPCutscene(world);
}

/** Shows the subtitles of whichever cutscene is on the stage, and has Esc skip it. */
export function connectCutscene(): () => void {
  let subtitles: Subtitles | undefined;
  let stopTime: (() => void) | undefined;
  const clear = () => {
    stopTime?.();
    subtitles?.dispose();
    stopTime = subtitles = undefined;
  };
  const stopStage = hgrpCutscenes.subscribe(({ shown }, previous) => {
    if (shown?.cutscene === previous.shown?.cutscene) return;
    clear();
    if (!shown || shown.cutscene.lines.length === 0) return;
    const { lines } = shown.cutscene;
    const mounted = (subtitles = mountSubtitles());
    stopTime = cutsceneTime.subscribe((time) => mounted.show(lineAt(lines, time)));
    mounted.show(lineAt(lines, hgrpCutsceneTime()));
  });
  const offKey = registerShortcut({
    code: 'Escape',
    key: 'Esc',
    group: 'general',
    description: { en: 'Skip the cutscene', zh: '跳过过场' },
    handler: closeCutscene,
    when: () => hasStage(hgrpCutscenes.getState()),
  });
  return () => {
    offKey();
    stopStage();
    clear();
    closeCutscene();
  };
}
