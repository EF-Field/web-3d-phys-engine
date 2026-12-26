// The React bindings of the workbench's stores. They live with the components so the stores
// themselves stay framework-free: the engine and stage import the stores, and an import of
// React there would put the whole React stack on the page's first load.

import { useStore } from 'zustand';
import { localeStore } from '../../i18n/locale';
import { type HGRPSceneryState, hgrpScenery } from '../../../stages/hgrp/scenery';
import type { Locale, Text } from '../../i18n/text';
import { type CombatStatusView, combatStatus } from '../combatStatus';
import { type ControlStateView, controlState } from '../controlState';
import { type HGRPCutscenesState, hgrpCutscenes } from '../../../stages/hgrp/cutscene';
import { cutsceneTime } from '../cutscene';
import { capture, type CaptureState } from '../capture';
import { editor, editorTime, type EditorState } from '../editor';
import { type PerformanceView, performanceView } from '../performance';
import { preferences, type PreferenceState } from '../preferences';
import { firstPersonView, playhead, workbench, type WorkbenchState } from '../store';
import { type ViewBasis, viewBasis } from '../../workbench/world';

/** Subscribes a component to one slice of the workbench; it re-renders when that slice changes. */
export function useWorkbench<T>(selector: (state: WorkbenchState) => T): T {
  return useStore(workbench, selector);
}

/** One part of the user's preferences; it re-renders when that part changes. */
export function usePreferences<T>(selector: (state: PreferenceState) => T): T {
  return useStore(preferences, selector);
}

/** One part of the export panel's state, re-rendering the component when it changes. */
export function useCapture<T>(selector: (state: CaptureState) => T): T {
  return useStore(capture, selector);
}

/** One part of the scenery selection, re-rendering the component when it changes. */
export function useScenery<T>(selector: (state: HGRPSceneryState) => T): T {
  return useStore(hgrpScenery, selector);
}

/** The current locale, re-rendering the component when it changes. */
export function useLocale(): Locale {
  return useStore(localeStore, (state) => state.locale);
}

/** Reads a `Text` in the current locale, re-rendering the component when it changes. */
export function useText(): (value: Text) => string {
  const locale = useLocale();
  return (value) => value[locale];
}

// The frame samples change every frame: a component selects the one part it shows, and a selector
// returns a part of the sample (kept by identity while unchanged) or a primitive, never a new
// object or array, which would differ on every call and wake the component every sample.

/** One part of the controlled character's state machine; undefined parts while nothing is controlled. */
export function useControlState<T>(selector: (view: ControlStateView | undefined) => T): T {
  return useStore(controlState, selector);
}

/** One part of the controlled character's combat status. */
export function useCombatStatus<T>(selector: (view: CombatStatusView | undefined) => T): T {
  return useStore(combatStatus, selector);
}

/** Whether the camera sees from a character's eyes. */
export function useFirstPerson(): boolean {
  return useStore(firstPersonView);
}

/** The playing clip's time, re-rendering the component every frame it moves. */
export function usePlayheadTime(): number {
  return useStore(playhead);
}

/** The active camera's orientation, re-rendering the component whenever the view turns. */
export function useViewBasis(): ViewBasis {
  return useStore(viewBasis);
}

/** One part of the performance readings, sampled twice a second. */
export function usePerformance<T>(selector: (view: PerformanceView) => T): T {
  return useStore(performanceView, selector);
}

/** One slice of the editor; it re-renders when that slice changes. */
export function useEditor<T>(selector: (state: EditorState) => T): T {
  return useStore(editor, selector);
}

/** The editor timeline's time, re-rendering the component every frame it moves. */
export function useEditorTime(): number {
  return useStore(editorTime);
}

/** One part of the cutscenes' state, re-rendering the component when it changes. */
export function useCutscenes<T>(selector: (state: HGRPCutscenesState) => T): T {
  return useStore(hgrpCutscenes, selector);
}

/** The playing cutscene's time, re-rendering the component every frame it moves. */
export function useCutsceneTime(): number {
  return useStore(cutsceneTime);
}

/** Who the roster offers: a base body only while it stands there, asked for by name. */
export const useRosterCharacters = () =>
  useWorkbench((state) => state.characters).filter(({ baseBody, onStage }) => !baseBody || onStage);
