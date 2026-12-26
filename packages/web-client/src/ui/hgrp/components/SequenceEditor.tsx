import { Button, IconButton, Slider, TextField, Tooltip } from '@radix-ui/themes';
import {
  FileUp,
  FolderOpen,
  MessageCircle,
  Music,
  Pause,
  PersonStanding,
  Play,
  Plus,
  Repeat,
  Save,
  Scissors,
  Smile,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import {
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  itemLength,
  sequenceDuration,
  trackItems,
  TRACK_KINDS,
  type SequenceItem,
  type SequenceTrackKind,
} from '@animation/sequence/types';
import {
  addFiles,
  closeEditor,
  openSequence,
  placeSource,
  removeItem,
  saveSequence,
  seekEditor,
  selectItem,
  setEditorCameraView,
  setEditorLoop,
  setEditorPlaying,
  setEditorZoom,
  setSourceFit,
  splitSelected,
  updateItem,
  type EditorItemRef,
} from '../editor';
import { SliderField, SwitchField } from '../../workbench/ControlFields';
import { ToggleIconButton } from './ToggleIconButton';
import { useEditor, useEditorTime } from './hooks';
import { useMessages } from './messages';

const FRAME = 1 / 30;
// The shortest cut an edge can be dragged to
const MIN_CUT = 2 * FRAME;
// How close, in pixels, an edge comes to another before it snaps there
const SNAP_PX = 8;
const EDGE_PX = 6;
const RULER_STEPS = [0.5, 1, 2, 5, 10, 30, 60];

const toFrame = (seconds: number) => Math.round(seconds / FRAME) * FRAME;

function formatClock(seconds: number): string {
  const safe = Math.max(0, seconds);
  const mins = Math.floor(safe / 60);
  return `${mins}:${(safe - mins * 60).toFixed(2).padStart(5, '0')}`;
}

const TRACKS = TRACK_KINDS;
const ACCEPT = '.vmd,audio/*,.mp3,.wav,.ogg,.m4a,.flac';

function EditorClock() {
  return <>{formatClock(useEditorTime())}</>;
}

function Playhead({ zoom }: { zoom: number }) {
  const time = useEditorTime();
  return <div className="hgrp-seq-playhead" style={{ left: time * zoom }} />;
}

// A library source dragged onto the lanes: the data type names the track it goes on, so a lane
// can tell during the drag (when the data itself is unreadable) whether it takes the drop
const sourceType = (kind: SequenceTrackKind) => `application/x-hgrp-source-${kind}`;

function takesDrop(event: ReactDragEvent, kind: SequenceTrackKind): boolean {
  const { types } = event.dataTransfer;
  return types.includes(sourceType(kind)) || types.includes('Files');
}

type Drag = { mode: 'move' | 'in' | 'out'; index: number; x: number; item: SequenceItem };

// Where `start` lands when one of the item's edges comes within reach of another item's edge
function snapStart(start: number, length: number, others: SequenceItem[], zoom: number): number {
  let best = start;
  let distance = SNAP_PX / zoom;
  for (const other of others) {
    const end = other.start + itemLength(other);
    for (const [edge, offset] of [
      [other.start, 0],
      [end, 0],
      [other.start, length],
      [end, length],
    ] as const) {
      const candidate = edge - offset;
      if (Math.abs(candidate - start) < distance) {
        distance = Math.abs(candidate - start);
        best = candidate;
      }
    }
  }
  return Math.max(0, best === start ? toFrame(start) : best);
}

type Scrub = (event: ReactPointerEvent<HTMLElement>) => void;

function Lane({
  kind,
  zoom,
  scrubStart,
  scrub,
}: {
  kind: SequenceTrackKind;
  zoom: number;
  scrubStart: Scrub;
  scrub: Scrub;
}) {
  const items = useEditor((state) => trackItems(state.sequence, kind));
  const sources = useEditor((state) => state.sequence.sources);
  const files = useEditor((state) => state.files);
  const selected = useEditor((state) =>
    state.selected?.track === kind ? state.selected.index : undefined,
  );
  const drag = useRef<Drag | undefined>(undefined);
  const [dropAt, setDropAt] = useState<number | undefined>(undefined);
  const t = useMessages().editor;

  const dropTime = (event: ReactDragEvent<HTMLDivElement>) =>
    toFrame(Math.max(0, (event.clientX - event.currentTarget.getBoundingClientRect().left) / zoom));

  const over = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!takesDrop(event, kind)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDropAt(dropTime(event));
  };

  const drop = (event: ReactDragEvent<HTMLDivElement>) => {
    setDropAt(undefined);
    if (!takesDrop(event, kind)) return;
    event.preventDefault();
    const time = dropTime(event);
    const source = event.dataTransfer.getData(sourceType(kind));
    if (source) placeSource(source, time);
    else if (event.dataTransfer.files.length > 0) {
      void addFiles(Array.from(event.dataTransfer.files), time);
    }
  };

  const grab = (event: ReactPointerEvent<HTMLDivElement>, index: number) => {
    event.stopPropagation();
    const box = event.currentTarget.getBoundingClientRect();
    const offset = event.clientX - box.left;
    const mode = offset < EDGE_PX ? 'in' : offset > box.width - EDGE_PX ? 'out' : 'move';
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { mode, index, x: event.clientX, item: items[index] };
    selectItem({ track: kind, index });
  };

  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current) return;
    const { item, index } = current;
    const ref = { track: kind, index };
    const dt = (event.clientX - current.x) / zoom;
    const speed = item.speed ?? 1;
    if (current.mode === 'move') {
      const others = items.filter((_, i) => i !== index);
      updateItem(ref, { start: snapStart(item.start + dt, itemLength(item), others, zoom) });
    } else if (current.mode === 'in') {
      const cut = Math.min(Math.max(toFrame(item.in + dt * speed), 0), item.out - MIN_CUT);
      updateItem(ref, { in: cut, start: item.start + (cut - item.in) / speed });
    } else {
      const length = sources.find((source) => source.id === item.source)?.duration ?? item.out;
      updateItem(ref, {
        out: Math.min(Math.max(toFrame(item.out + dt * speed), item.in + MIN_CUT), length),
      });
    }
  };

  const release = () => {
    drag.current = undefined;
  };

  return (
    <div
      className="hgrp-seq-lane"
      data-kind={kind}
      aria-label={t.tracks[kind]}
      onPointerDown={(event) => {
        selectItem(undefined);
        scrubStart(event);
      }}
      onPointerMove={scrub}
      onDragOver={over}
      onDragLeave={() => setDropAt(undefined)}
      onDrop={drop}
    >
      {items.length === 0 && <span className="hgrp-seq-lane-empty">{t.dropHere}</span>}
      {dropAt !== undefined && <div className="hgrp-seq-drop" style={{ left: dropAt * zoom }} />}
      {items.map((item, index) => {
        const source = sources.find((candidate) => candidate.id === item.source);
        const missing = !files.has(item.source);
        return (
          <div
            key={index}
            className="hgrp-seq-item"
            data-selected={index === selected || undefined}
            data-missing={missing || undefined}
            title={missing ? t.missing : source?.file}
            style={{ left: item.start * zoom, width: itemLength(item) * zoom }}
            onPointerDown={(event) => grab(event, index)}
            onPointerMove={move}
            onPointerUp={release}
            onPointerCancel={release}
          >
            {(item.blendIn ?? 0) > 0 && (
              <div className="hgrp-seq-blend" style={{ width: (item.blendIn ?? 0) * zoom }} />
            )}
            <span className="hgrp-seq-item-label">{source?.file ?? item.source}</span>
          </div>
        );
      })}
    </div>
  );
}

function Timeline() {
  const zoom = useEditor((state) => state.zoom);
  const duration = useEditor((state) => sequenceDuration(state.sequence));
  const width = (duration + 10) * zoom;
  const step = RULER_STEPS.find((candidate) => candidate * zoom >= 60) ?? 120;

  const timeAt = (event: ReactPointerEvent<HTMLElement>) => {
    const lane = event.currentTarget.closest('.hgrp-seq-canvas')!.getBoundingClientRect();
    return Math.max(0, (event.clientX - lane.left) / zoom);
  };

  const scrubStart: Scrub = (event) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    seekEditor(timeAt(event));
  };

  const scrub: Scrub = (event) => {
    if (event.buttons === 1) seekEditor(timeAt(event));
  };

  return (
    <div
      className="hgrp-seq-scroll"
      onWheel={(event) => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        setEditorZoom(zoom * Math.exp(-event.deltaY * 0.002));
      }}
    >
      <div className="hgrp-seq-canvas" style={{ width }}>
        <div className="hgrp-seq-ruler" onPointerDown={scrubStart} onPointerMove={scrub}>
          {Array.from({ length: Math.ceil(width / zoom / step) }, (_, k) => (
            <span key={k} className="hgrp-seq-tick" style={{ left: k * step * zoom }}>
              {formatClock(k * step)}
            </span>
          ))}
        </div>
        {TRACKS.map((kind) => (
          <Lane key={kind} kind={kind} zoom={zoom} scrubStart={scrubStart} scrub={scrub} />
        ))}
        <Playhead zoom={zoom} />
      </div>
    </div>
  );
}

const TRACK_ICONS = {
  body: PersonStanding,
  face: Smile,
  lip: MessageCircle,
  camera: Video,
  audio: Music,
} as const;

function TrackIcon({ kind }: { kind: SequenceTrackKind }) {
  const Icon = TRACK_ICONS[kind];
  return <Icon size={12} />;
}

function TrackHeads() {
  const t = useMessages().editor;
  return (
    <div className="hgrp-seq-heads">
      {TRACKS.map((kind) => (
        <div key={kind} className="hgrp-seq-head" data-kind={kind}>
          <TrackIcon kind={kind} />
          {t.tracks[kind]}
        </div>
      ))}
    </div>
  );
}

function Library() {
  const sources = useEditor((state) => state.sequence.sources);
  const files = useEditor((state) => state.files);
  const t = useMessages().editor;
  return (
    <div className="hgrp-seq-library">
      <div className="hgrp-field-label">{t.library}</div>
      {sources.length === 0 && <div className="hgrp-seq-hint">{t.libraryEmpty}</div>}
      {sources.map((source) => (
        <div
          key={source.id}
          className="hgrp-seq-source"
          data-missing={!files.has(source.id) || undefined}
          title={files.has(source.id) ? t.dragSource : t.missing}
          draggable
          onDragStart={(event) => {
            event.dataTransfer.setData(sourceType(source.part), source.id);
            event.dataTransfer.effectAllowed = 'copy';
          }}
        >
          <TrackIcon kind={source.part} />
          <span className="hgrp-seq-source-name">
            {t.source(source.file, source.duration.toFixed(1))}
          </span>
          <Tooltip content={t.place}>
            <IconButton
              size="1"
              variant="ghost"
              color="gray"
              onClick={() => placeSource(source.id)}
              aria-label={t.place}
            >
              <Plus size={12} />
            </IconButton>
          </Tooltip>
        </div>
      ))}
    </div>
  );
}

function NumberInput({
  label,
  value,
  step = FRAME,
  min = 0,
  onChange,
}: {
  label: string;
  value: number;
  step?: number;
  min?: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="hgrp-seq-number">
      <span className="hgrp-field-label">{label}</span>
      <TextField.Root
        size="1"
        type="number"
        step={step}
        min={min}
        value={Number(value.toFixed(3))}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (Number.isFinite(next) && next >= min) onChange(next);
        }}
      />
    </label>
  );
}

function ItemFields({ at }: { at: EditorItemRef }) {
  const item = useEditor((state) => trackItems(state.sequence, at.track)[at.index]);
  const source = useEditor((state) =>
    state.sequence.sources.find((candidate) => candidate.id === item?.source),
  );
  const m = useMessages();
  const t = m.editor;
  const [smoothing, setSmoothing] = useState(source?.fit?.smoothing ?? 0);
  if (!item) return null;
  const set = (patch: Partial<SequenceItem>) => updateItem(at, patch);
  const fit = source?.fit;
  const length = source?.duration ?? item.out;
  return (
    <div className="hgrp-seq-fields">
      <NumberInput label={t.start} value={item.start} onChange={(start) => set({ start })} />
      <NumberInput
        label={t.in}
        value={item.in}
        onChange={(cut) => set({ in: Math.min(cut, item.out - MIN_CUT) })}
      />
      <NumberInput
        label={t.out}
        value={item.out}
        onChange={(cut) => set({ out: Math.min(Math.max(cut, item.in + MIN_CUT), length) })}
      />
      <NumberInput
        label={t.speed}
        value={item.speed ?? 1}
        step={0.05}
        min={0.05}
        onChange={(speed) => set({ speed })}
      />
      {at.track === 'body' && (
        <>
          <NumberInput
            label={t.blendIn}
            value={item.blendIn ?? 0}
            step={0.1}
            onChange={(blendIn) => set({ blendIn })}
          />
          <SwitchField
            label={t.loopItem}
            checked={item.loop ?? false}
            onCheckedChange={(loop) => set({ loop })}
          />
        </>
      )}
      {source && fit && (
        <>
          <SwitchField
            label={m.mmd.softIk}
            checked={fit.softIk > 0}
            onCheckedChange={(on) => void setSourceFit(source.id, { softIk: on ? 0.02 : 0 })}
          />
          <SliderField
            label={m.mmd.smoothing}
            value={smoothing}
            min={0}
            max={3}
            step={0.5}
            onChange={setSmoothing}
            onCommit={(smoothing) => void setSourceFit(source.id, { smoothing })}
          />
        </>
      )}
      <Tooltip content={t.splitHint}>
        <Button size="1" variant="soft" color="gray" onClick={splitSelected}>
          <Scissors size={12} />
          {t.split}
        </Button>
      </Tooltip>
      <Button size="1" variant="soft" color="red" onClick={() => removeItem(at)}>
        <Trash2 size={12} />
        {t.remove}
      </Button>
    </div>
  );
}

export function SequenceEditor() {
  const playing = useEditor((state) => state.playing);
  const loop = useEditor((state) => state.loop);
  const cameraView = useEditor((state) => state.cameraView);
  const busy = useEditor((state) => state.busy);
  const error = useEditor((state) => state.error);
  const zoom = useEditor((state) => state.zoom);
  const selected = useEditor((state) => state.selected);
  const duration = useEditor((state) => sequenceDuration(state.sequence));
  const vmdInput = useRef<HTMLInputElement>(null);
  const jsonInput = useRef<HTMLInputElement>(null);
  const m = useMessages();
  const t = m.editor;

  return (
    <footer className="hgrp-transport-wrap">
      <div className="hgrp-seq hgrp-glass-panel">
        <div className="hgrp-transport-row">
          <div className="hgrp-transport-controls">
            <span className="hgrp-panel-title">{t.title}</span>
            <IconButton
              size="1"
              variant="solid"
              color="amber"
              onClick={() => setEditorPlaying(!playing)}
              aria-label={playing ? m.common.pause : m.common.play}
            >
              {playing ? <Pause size={13} /> : <Play size={13} />}
            </IconButton>
            <Tooltip content={t.loop}>
              <ToggleIconButton
                size="1"
                pressed={loop}
                color="amber"
                onClick={() => setEditorLoop(!loop)}
                aria-label={t.loop}
              >
                <Repeat size={13} />
              </ToggleIconButton>
            </Tooltip>
            <Tooltip content={t.cameraView}>
              <ToggleIconButton
                size="1"
                pressed={cameraView}
                color="amber"
                onClick={() => setEditorCameraView(!cameraView)}
                aria-label={t.cameraView}
              >
                <Video size={13} />
              </ToggleIconButton>
            </Tooltip>
            <span className="hgrp-time-readout hgrp-mono">
              <EditorClock /> / {formatClock(duration)}
            </span>
            <div className="hgrp-seq-zoom" title={t.zoom}>
              <Slider
                size="1"
                min={Math.log(5)}
                max={Math.log(400)}
                step={0.01}
                value={[Math.log(zoom)]}
                onValueChange={([value]) => setEditorZoom(Math.exp(value))}
                aria-label={t.zoom}
              />
            </div>
            {busy && <span className="hgrp-seq-hint">{t.working}</span>}
          </div>
          <div className="hgrp-transport-controls hgrp-seq-actions">
            <Button
              size="1"
              variant="soft"
              disabled={busy}
              onClick={() => vmdInput.current?.click()}
            >
              <FileUp size={12} />
              {t.addFiles}
            </Button>
            <Button size="1" variant="soft" color="gray" onClick={() => jsonInput.current?.click()}>
              <FolderOpen size={12} />
              {t.open}
            </Button>
            <Button size="1" variant="soft" color="gray" onClick={saveSequence}>
              <Save size={12} />
              {t.save}
            </Button>
            <IconButton
              size="1"
              variant="ghost"
              color="gray"
              onClick={closeEditor}
              aria-label={t.close}
            >
              <X size={14} />
            </IconButton>
          </div>
        </div>
        {error && <div className="hgrp-readout-pill">{error}</div>}
        <div className="hgrp-seq-body">
          <Library />
          <TrackHeads />
          <Timeline />
        </div>
        {selected && <ItemFields key={`${selected.track}:${selected.index}`} at={selected} />}
        <input
          ref={vmdInput}
          type="file"
          accept={ACCEPT}
          multiple
          hidden
          onChange={(event) => {
            if (event.target.files) void addFiles(Array.from(event.target.files));
            event.target.value = '';
          }}
        />
        <input
          ref={jsonInput}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void openSequence(file);
            event.target.value = '';
          }}
        />
      </div>
    </footer>
  );
}
