import { IconButton, SegmentedControl, Slider, Tooltip } from '@radix-ui/themes';
import { Clapperboard, Loader2, Pause, Play, RotateCcw, TriangleAlert, X } from 'lucide-react';
import { useRef } from 'react';
import {
  hgrpCutsceneTime,
  seekHGRPCutscene,
  setHGRPCutscenePlaying,
  setHGRPCutsceneSpeed,
} from '../../../stages/hgrp/cutscene';
import { closeCutscene } from '../cutscene';
import { useCutsceneName } from './CutsceneList';
import { useCutscenes, useCutsceneTime } from './hooks';
import { megabytes, ProgressBar } from '../../workbench/LoadProgress';
import { useMessages } from './messages';

const SPEEDS = [0.25, 0.5, 1, 2] as const;

function TimeSlider({ duration, label }: { duration: number; label: string }) {
  const time = useCutsceneTime();
  return (
    <Slider
      size="1"
      min={0}
      max={duration}
      step={0.001}
      value={[Math.min(time, duration)]}
      onValueChange={([next]) => seekHGRPCutscene(next)}
      aria-label={label}
    />
  );
}

function TimeReadout({ duration }: { duration: number }) {
  const time = useCutsceneTime();
  return (
    <span className="hgrp-time-readout hgrp-mono">
      {time.toFixed(2)} / {duration.toFixed(2)}
    </span>
  );
}

/** The transport of the cutscene on the stage; while one loads, or could not, what there is to say. */
export function CutsceneBar() {
  const opening = useCutscenes((state) => state.opening);
  const shown = useCutscenes((state) => state.shown);
  const load = useCutscenes((state) => state.load);
  const error = useCutscenes((state) => state.error);
  const resumes = useRef(false);
  const nameOf = useCutsceneName();
  const m = useMessages();
  const t = m.cutscene;

  const row = shown?.row ?? opening;
  const playing = shown?.playing ?? false;
  const replay = () => {
    seekHGRPCutscene(0);
    setHGRPCutscenePlaying(true);
  };
  const togglePlaying = () => {
    if (!playing && shown && hgrpCutsceneTime() >= shown.cutscene.duration) replay();
    else setHGRPCutscenePlaying(!playing);
  };
  const release = () => {
    if (resumes.current) setHGRPCutscenePlaying(true);
    resumes.current = false;
  };
  return (
    <footer className="hgrp-transport-wrap hgrp-cutscene-bar">
      <div className="hgrp-transport hgrp-glass-panel">
        <div className="hgrp-transport-row">
          <span className="hgrp-cutscene-name">
            {opening ? (
              <Loader2 size={13} className="hgrp-spin" />
            ) : (
              <Clapperboard size={13} style={{ flexShrink: 0, color: 'var(--hgrp-accent)' }} />
            )}
            <span className="hgrp-clip-trigger-name">
              {row ? nameOf(row) : t.failed(error)}
              {opening && ` · ${load ? t.load[load.stage] : t.loading}`}
            </span>
            {opening && load && load.stage !== 'setup' && (
              <span className="hgrp-mono">
                {Math.floor((load.done * 100) / load.total)}%
                {load.stage === 'level'
                  ? ` · ${megabytes(load.loadedBytes)} / ${megabytes(load.totalBytes)} MB`
                  : ` · ${load.done}/${load.total}`}
              </span>
            )}
            {shown && shown.missing.length > 0 && (
              <Tooltip content={t.missing(shown.missing.join(', '))}>
                <TriangleAlert size={13} color="var(--amber-11)" aria-label={t.missingLabel} />
              </Tooltip>
            )}
          </span>
          <div className="hgrp-transport-controls">
            {shown && (
              <>
                <Tooltip content={t.restart}>
                  <IconButton
                    size="1"
                    variant="ghost"
                    color="gray"
                    onClick={replay}
                    aria-label={t.restart}
                  >
                    <RotateCcw size={13} />
                  </IconButton>
                </Tooltip>
                <Tooltip content={playing ? m.common.pause : m.common.play}>
                  <IconButton
                    size="1"
                    variant="solid"
                    color="amber"
                    onClick={togglePlaying}
                    aria-label={playing ? m.common.pause : m.common.play}
                  >
                    {playing ? <Pause size={13} /> : <Play size={13} />}
                  </IconButton>
                </Tooltip>
                <SegmentedControl.Root
                  size="1"
                  value={String(shown.speed)}
                  onValueChange={(value) => setHGRPCutsceneSpeed(Number(value))}
                >
                  {SPEEDS.map((speed) => (
                    <SegmentedControl.Item key={speed} value={String(speed)}>
                      {speed}×
                    </SegmentedControl.Item>
                  ))}
                </SegmentedControl.Root>
              </>
            )}
            {/* One on the stage is closed from the top-right corner (CutsceneClose) */}
            {!row && (
              <Tooltip content={t.dismiss}>
                <IconButton
                  size="1"
                  variant="ghost"
                  color="gray"
                  onClick={closeCutscene}
                  aria-label={t.dismiss}
                >
                  <X size={14} />
                </IconButton>
              </Tooltip>
            )}
          </div>
        </div>
        {opening && (
          <ProgressBar
            value={load && load.stage !== 'setup' ? load.done / load.total : undefined}
          />
        )}
        {shown && (
          <div className="hgrp-timeline-row">
            <div
              className="hgrp-timeline-slider-wrap"
              onPointerDown={() => {
                resumes.current = playing;
                if (playing) setHGRPCutscenePlaying(false);
              }}
              onPointerUp={release}
              onPointerCancel={release}
            >
              <TimeSlider duration={shown.cutscene.duration} label={t.timeline} />
            </div>
            <TimeReadout duration={shown.cutscene.duration} />
          </div>
        )}
      </div>
    </footer>
  );
}
