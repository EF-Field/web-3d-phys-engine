import { SequenceAudio } from '@ecs/audio/SequenceAudio';
import { SequenceComponent } from '@ecs/components/rendering/SequenceComponent';
import type { CameraSampler } from '@animation/camera/pose';
import type { FacialSampler } from '@animation/facial/facial';
import { SequenceRun } from '@animation/sequence/evaluate';
import { readVmd } from '@animation/mmd/vmd';
import { attachHGRPMmdMotion, hgrpMmdCamera, hgrpMmdClipName } from '@hgrp/prefabs/mmdMotion';
import { hgrpMmdFace } from '@hgrp/prefabs/mmdFace';
import { hgrpMmdFaceParts } from '@hgrp/readers/mmdFace';
import {
  emptySequence,
  itemLength,
  readSequence,
  trackItems,
  writeSequence,
  type Sequence,
  type SequenceItem,
  type SequenceSource,
  type SequenceTrackKind,
} from '@animation/sequence/types';
import { createStore } from 'zustand/vanilla';
import { hgrpContent, type HGRPStageCharacter } from '../../stages/hgrp/characters';
import { onHGRPControlChange } from '../../stages/hgrp/control';
import { registerShortcut } from '../shortcuts';
import { frameSampleStore } from './frameSample';
import { motionFileId } from './motionFile';
import { isControlling, subjectHGRPCharacter, workbench } from './store';
import { getWorkbenchWorld } from '../workbench/world';

// The editor on a character: its timeline run, and the camera sources as scaled to it
interface EditorBinding {
  character: HGRPStageCharacter;
  run: SequenceRun;
  cameras: Map<string, CameraSampler>;
  faces: Map<string, FacialSampler>;
}

/** An item, by its track and its index there. */
export interface EditorItemRef {
  track: SequenceTrackKind;
  index: number;
}

/**
 * The editor mode: a timeline of cuts of local motion and music files played on the subject.
 * The sequence and the files outlive the mode; the binding to a character (its
 * SequenceComponent) exists only while the mode is open, and closing it is the one place that
 * takes it away. The audio player lives as long as the workbench (`connectEditor`).
 */
export interface EditorState {
  open: boolean;
  sequence: Sequence;
  // The files at hand, by source id; a source without one is missing until it is given again
  files: ReadonlyMap<string, File>;
  selected: EditorItemRef | undefined;
  playing: boolean;
  loop: boolean;
  // Timeline pixels per second
  zoom: number;
  busy: boolean;
  error: string;
  // Whether the camera track takes the view
  cameraView: boolean;
  binding: EditorBinding | undefined;
  audio: SequenceAudio | undefined;
}

const FIT_DEFAULTS = { softIk: 0.02, smoothing: 1 };
// The fade a file added after another gets
const CHAIN_BLEND = 0.5;
const FRAME = 1 / 30;

export const editor = createStore<EditorState>()(() => ({
  open: false,
  sequence: emptySequence(),
  files: new Map(),
  selected: undefined,
  playing: false,
  loop: true,
  zoom: 40,
  busy: false,
  error: '',
  cameraView: true,
  binding: undefined,
  audio: undefined,
}));

/** The timeline's time, sampled each frame while shown. */
export const editorTime = frameSampleStore(() => editor.getState().binding?.run.time ?? 0);

const motionOf = (source: string) => source.slice(0, source.indexOf('#'));

function withItems(sequence: Sequence, kind: SequenceTrackKind, items: SequenceItem[]): Sequence {
  return {
    ...sequence,
    tracks: sequence.tracks.map((track) => (track.kind === kind ? { ...track, items } : track)),
  };
}

// A motion file bakes onto the body; anything else is taken for sound
// The parts a file brings: a motion file its body motion and its camera, whichever it keys
async function partsOf(file: File, data: ArrayBuffer): Promise<SequenceTrackKind[]> {
  if (!file.name.toLowerCase().endsWith('.vmd')) return ['audio'];
  const motion = await readVmd(data);
  const parts: SequenceTrackKind[] = [];
  if (motion.bones.size > 0) parts.push('body');
  parts.push(...hgrpMmdFaceParts(motion.morphs.keys()));
  if (motion.camera) parts.push('camera');
  if (parts.length === 0) throw new Error(`${file.name}: no motion, expression or camera keys`);
  return parts;
}

// Whether there is sound to play: then the music is the timeline's clock
function hasSound(state: EditorState): boolean {
  return trackItems(state.sequence, 'audio').some((item) => state.audio?.has(item.source));
}

// Plays the sound from where the timeline is, when it plays at all
function cueAudio(): void {
  const state = editor.getState();
  const { audio, binding } = state;
  if (!audio) return;
  if (state.playing && binding && hasSound(state)) {
    audio.play(state.sequence, binding.run.time, state.loop);
  } else {
    audio.stop();
  }
}

function report(error: unknown): void {
  editor.setState({ error: error instanceof Error ? error.message : String(error) });
}

async function busy<T>(work: () => Promise<T>): Promise<T | undefined> {
  editor.setState({ busy: true, error: '' });
  try {
    return await work();
  } catch (error) {
    report(error);
    return undefined;
  } finally {
    editor.setState({ busy: false });
  }
}

// Bakes the motion on the character unless baked with this fit already; its clip's length
async function bake(
  character: HGRPStageCharacter,
  source: Pick<SequenceSource, 'id' | 'fit'>,
  file: File,
): Promise<number> {
  const fit = source.fit ?? FIT_DEFAULTS;
  const motion = await attachHGRPMmdMotion(
    character,
    await file.arrayBuffer(),
    motionOf(source.id),
    fit,
  );
  return motion.duration;
}

// The camera of a motion file, scaled to the character; its length
async function scaleCamera(
  character: HGRPStageCharacter,
  cameras: Map<string, CameraSampler>,
  id: string,
  file: File,
): Promise<number> {
  const camera = await hgrpMmdCamera(character, await file.arrayBuffer());
  if (!camera) throw new Error(`${file.name}: no camera keys`);
  cameras.set(id, camera.sample);
  return camera.duration;
}

// A motion file's face or lip expressions on the character's face rig; their length
async function fitFace(
  character: HGRPStageCharacter,
  faces: Map<string, FacialSampler>,
  source: Pick<SequenceSource, 'id' | 'part'>,
  file: File,
): Promise<number> {
  const part = source.part === 'lip' ? 'lip' : 'face';
  const face = await hgrpMmdFace(hgrpContent(), character, await file.arrayBuffer(), part);
  if (!face) throw new Error(`${file.name}: no ${part} expressions this character can make`);
  faces.set(source.id, face.sample);
  return face.duration;
}

// Readies a source's file on the character; its length
function prepareOn(
  binding: Omit<EditorBinding, 'run'>,
  source: Pick<SequenceSource, 'id' | 'fit' | 'part'>,
  file: File,
): Promise<number> {
  const { character } = binding;
  switch (source.part) {
    case 'camera':
      return scaleCamera(character, binding.cameras, source.id, file);
    case 'face':
    case 'lip':
      return fitFace(character, binding.faces, source, file);
    default:
      return bake(character, source, file);
  }
}

// Readies every source whose file is at hand on the character
async function prepareAll(binding: Omit<EditorBinding, 'run'>): Promise<void> {
  const { sequence, files } = editor.getState();
  for (const source of sequence.sources) {
    const file = files.get(source.id);
    if (file && source.part !== 'audio') await prepareOn(binding, source, file);
  }
}

function unbind(): void {
  const binding = editor.getState().binding;
  binding?.character.entity?.removeComponent(SequenceComponent.componentName);
  editor.setState({ binding: undefined });
}

async function bind(character: HGRPStageCharacter): Promise<void> {
  unbind();
  const world = getWorkbenchWorld();
  const entity = character.entity;
  if (!world || !entity) return;
  const cameras = new Map<string, CameraSampler>();
  const faces = new Map<string, FacialSampler>();
  await prepareAll({ character, cameras, faces });
  const state = editor.getState();
  const run = new SequenceRun(state.sequence, (id) => {
    const source = run.sequence.sources.find((candidate) => candidate.id === id);
    return source ? hgrpMmdClipName(motionOf(id), source.fit ?? FIT_DEFAULTS) : '';
  });
  run.loop = state.loop;
  run.clock = () => editor.getState().audio?.now();
  run.cameraOf = (id) => cameras.get(id);
  run.facialOf = (id) => faces.get(id);
  entity.addComponent(
    world.createComponent(SequenceComponent, {
      run,
      playing: state.playing,
      camera: state.cameraView,
    }),
  );
  editor.setState({ binding: { character, run, cameras, faces } });
}

function componentOf(state: EditorState): SequenceComponent | undefined {
  return state.binding?.character.entity?.tryGetComponent(SequenceComponent);
}

/** Opens the editor on the subject; control mode, which plays the keys, ends it. */
export function openEditor(): Promise<void> {
  const subject = subjectHGRPCharacter();
  if (!subject || isControlling()) return Promise.resolve();
  editor.setState({ open: true });
  return busy(() => bind(subject)).then(() => undefined);
}

export function closeEditor(): void {
  unbind();
  editor.getState().audio?.stop();
  editor.setState({ open: false, playing: false });
}

/** Wires the editor to the stage: it follows the subject, and gives way to control mode. */
export function connectEditor(): () => void {
  editor.setState({ audio: new SequenceAudio() });
  const offControl = onHGRPControlChange(() => {
    if (isControlling() && editor.getState().open) closeEditor();
  });
  const offSubject = workbench.subscribe((state, previous) => {
    if (state.subjectId === previous.subjectId || !editor.getState().open) return;
    const subject = subjectHGRPCharacter();
    if (subject) void busy(() => bind(subject));
    else unbind();
  });
  // The run reads the sequence it was given: an edit hands it the new one, and the sound is
  // cued again for it
  const offSequence = editor.subscribe((state, previous) => {
    if (!state.binding || state.sequence === previous.sequence) return;
    state.binding.run.sequence = state.sequence;
    if (state.audio?.playing) cueAudio();
  });
  const editing = () => editor.getState().open;
  const offKeys = [
    registerShortcut({
      code: 'KeyB',
      key: 'B',
      group: 'editor',
      description: {
        en: 'Cut the selected clip at the playhead',
        zh: '在播放头处切开选中的片段',
      },
      handler: splitSelected,
      when: editing,
    }),
    ...(['Delete', 'Backspace'] as const).map((code) =>
      registerShortcut({
        code,
        key: code === 'Delete' ? 'Delete' : 'Backspace',
        group: 'editor',
        description: { en: 'Remove the selected clip', zh: '删除选中的片段' },
        handler: removeSelected,
        when: editing,
      }),
    ),
  ];
  return () => {
    closeEditor();
    offKeys.forEach((off) => off());
    offControl();
    offSubject();
    offSequence();
    editor.getState().audio?.dispose();
    editor.setState({ audio: undefined });
  };
}

// The item a new cut of `source` becomes: at the end of its track, a motion fading in over the
// one before it
function appended(sequence: Sequence, source: SequenceSource, start?: number): SequenceItem {
  const items = trackItems(sequence, source.part);
  const end = items.reduce((last, item) => Math.max(last, item.start + itemLength(item)), 0);
  const at = start ?? end;
  const follows = items.some(
    (item) => item.start < at && at <= item.start + itemLength(item) + FRAME,
  );
  return {
    source: source.id,
    start: at,
    in: 0,
    out: source.duration,
    ...(source.part === 'body' && follows ? { blendIn: CHAIN_BLEND } : {}),
  };
}

function append(sequence: Sequence, source: SequenceSource, start?: number): Partial<EditorState> {
  const items = trackItems(sequence, source.part);
  return {
    sequence: withItems(sequence, source.part, [...items, appended(sequence, source, start)]),
    selected: { track: source.part, index: items.length },
  };
}

// Makes a file's part ready to play (the motion baked on the bound character, the sound
// decoded); its length
async function prepare(source: Pick<SequenceSource, 'id' | 'fit' | 'part'>, file: File) {
  const { binding, audio } = editor.getState();
  if (source.part === 'audio') {
    if (!audio) throw new Error('no audio output');
    return audio.load(source.id, await file.arrayBuffer());
  }
  if (!binding) throw new Error('no character to bake on');
  return prepareOn(binding, source, file);
}

/**
 * Adds local files — motions (.vmd) and music: each new one becomes a source and an item at
 * the end of its track; a file a saved sequence names is matched by its content and fills that
 * source in.
 */
export function addFiles(list: Iterable<File>, at?: number): Promise<void> {
  return busy(async () => {
    for (const file of list) {
      const data = await file.arrayBuffer();
      const hash = await motionFileId(data);
      // A file's parts start together: its camera where its motion starts
      let start = at;
      for (const part of await partsOf(file, data)) {
        const id = `${hash}#${part}`;
        const known = editor.getState().sequence.sources.find((source) => source.id === id);
        const source: SequenceSource = known ?? {
          id,
          file: file.name,
          part,
          duration: 0,
          ...(part === 'body' ? { fit: FIT_DEFAULTS } : {}),
        };
        const duration = await prepare(source, file);
        const state = editor.getState();
        const files = new Map(state.files).set(id, file);
        if (known) {
          editor.setState({ files });
          continue;
        }
        const added = { ...source, duration };
        const sequence = { ...state.sequence, sources: [...state.sequence.sources, added] };
        const placed = append(sequence, added, start);
        start ??= trackItems(placed.sequence!, part).at(-1)?.start;
        editor.setState({ files, ...placed });
      }
    }
    cueAudio();
  });
}

/** Places another cut of a source on its track at `start`, the playhead by default. */
export function placeSource(id: string, start?: number): void {
  const { sequence, binding } = editor.getState();
  const source = sequence.sources.find((candidate) => candidate.id === id);
  if (source) editor.setState(append(sequence, source, start ?? binding?.run.time ?? 0));
}

/** Cuts the selected item in two at the playhead. */
export function splitSelected(): void {
  const { sequence, selected, binding } = editor.getState();
  if (!selected) return;
  const items = trackItems(sequence, selected.track).slice();
  const item = items[selected.index];
  const t = binding?.run.time ?? 0;
  if (!item || t <= item.start + FRAME || t >= item.start + itemLength(item) - FRAME) return;
  const cut = item.in + (t - item.start) * (item.speed ?? 1);
  const { blendIn: _, ...rest } = item;
  items[selected.index] = { ...item, out: cut };
  items.splice(selected.index + 1, 0, { ...rest, start: t, in: cut });
  editor.setState({
    sequence: withItems(sequence, selected.track, items),
    selected: { track: selected.track, index: selected.index + 1 },
  });
}

export function removeSelected(): void {
  const { selected } = editor.getState();
  if (selected) removeItem(selected);
}

export function updateItem(ref: EditorItemRef, patch: Partial<SequenceItem>): void {
  const { sequence } = editor.getState();
  const items = trackItems(sequence, ref.track).slice();
  if (!items[ref.index]) return;
  items[ref.index] = { ...items[ref.index], ...patch };
  editor.setState({ sequence: withItems(sequence, ref.track, items) });
}

export function removeItem(ref: EditorItemRef): void {
  const { sequence } = editor.getState();
  const items = trackItems(sequence, ref.track).filter((_, i) => i !== ref.index);
  editor.setState({ sequence: withItems(sequence, ref.track, items), selected: undefined });
}

export function selectItem(ref: EditorItemRef | undefined): void {
  editor.setState({ selected: ref });
}

/**
 * Fits the face and lip sources to the bound character again: its mouth speaks in the phoneme
 * family of the emotion its face rests in, which has changed.
 */
export function refitEditorFaces(): Promise<void> {
  const { binding, sequence, files } = editor.getState();
  if (!binding) return Promise.resolve();
  return busy(async () => {
    for (const source of sequence.sources) {
      const file = files.get(source.id);
      if (file && (source.part === 'face' || source.part === 'lip')) {
        await fitFace(binding.character, binding.faces, source, file);
      }
    }
  }).then(() => undefined);
}

/** Changes how a source is fitted to the character, baking it again. */
export function setSourceFit(
  id: string,
  fit: Partial<NonNullable<SequenceSource['fit']>>,
): Promise<void> {
  return busy(async () => {
    const { sequence, files, binding } = editor.getState();
    const source = sequence.sources.find((candidate) => candidate.id === id);
    const file = files.get(id);
    if (!source) return;
    const next = { ...source, fit: { ...FIT_DEFAULTS, ...source.fit, ...fit } };
    if (binding && file) await bake(binding.character, next, file);
    const current = editor.getState().sequence;
    editor.setState({
      sequence: {
        ...current,
        sources: current.sources.map((candidate) => (candidate.id === id ? next : candidate)),
      },
    });
  });
}

export function setEditorPlaying(playing: boolean): void {
  const state = editor.getState();
  const component = componentOf(state);
  if (component) component.playing = playing;
  editor.setState({ playing });
  cueAudio();
}

export function setEditorLoop(loop: boolean): void {
  const binding = editor.getState().binding;
  if (binding) binding.run.loop = loop;
  editor.setState({ loop });
  if (editor.getState().audio?.playing) cueAudio();
}

export function seekEditor(time: number): void {
  const state = editor.getState();
  state.binding?.run.seek(time);
  if (state.audio?.playing) cueAudio();
}

export function setEditorCameraView(cameraView: boolean): void {
  const component = componentOf(editor.getState());
  if (component) component.camera = cameraView;
  editor.setState({ cameraView });
}

export function setEditorZoom(zoom: number): void {
  editor.setState({ zoom: Math.min(Math.max(zoom, 5), 400) });
}

/** Downloads the sequence as JSON: its sources by name and content hash, none of their data. */
export function saveSequence(): void {
  const { sequence } = editor.getState();
  const url = URL.createObjectURL(
    new Blob([writeSequence(sequence)], { type: 'application/json' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = `${sequence.name}.sequence.json`;
  link.click();
  URL.revokeObjectURL(url);
}

/** Opens a saved sequence; its motions whose files are at hand are baked again. */
export function openSequence(file: File): Promise<void> {
  return busy(async () => {
    const sequence = readSequence(await file.text());
    editor.setState({ sequence, selected: undefined });
    const binding = editor.getState().binding;
    if (binding) await prepareAll(binding);
    editor.getState().binding?.run.seek(0);
    cueAudio();
  });
}
