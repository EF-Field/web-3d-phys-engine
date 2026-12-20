import { IconButton, Popover, SegmentedControl, Slider, Tooltip } from '@radix-ui/themes';
import { ChevronDown, ChevronUp, ChevronsUpDown, Film, Pause, Play, Repeat } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import { ToggleIconButton } from '../hgrp/components/ToggleIconButton';
import { useMessages } from '../hgrp/components/messages';

const SPEEDS = [0.25, 0.5, 1, 1.5, 2] as const;

export interface TransportProps {
  // Empty: the bind pose
  clip: string;
  playing: boolean;
  loop: boolean;
  // Seconds; 0 when nothing plays
  duration: number;
  open: boolean;
  onOpenChange(open: boolean): void;
  onPlaying(playing: boolean): void;
  onLoop(loop: boolean): void;
  onSeek(time: number): void;
  // Where the clip is, in seconds: a hook of its own subscription, read only by the clock and the
  // slider, so the rest of the bar re-renders when the playback itself changes
  usePlayhead(): number;
  // The clip picker in the popover over the clip button; `close` folds the popover
  clipPicker(close: () => void): ReactNode;
  // Left out where the stage plays at one speed only
  speed?: { value: number; onChange(speed: number): void };
  // Between the clip button and the controls (a state of the clip, an expression)
  extras?: ReactNode;
}

function formatClock(seconds: number): string {
  const safe = Math.max(0, seconds);
  const mins = Math.floor(safe / 60);
  return `${mins}:${(safe - mins * 60).toFixed(2).padStart(5, '0')}`;
}

function PlayheadClock({ usePlayhead }: Pick<TransportProps, 'usePlayhead'>) {
  return <>{formatClock(usePlayhead())}</>;
}

function PlayheadSlider({
  usePlayhead,
  duration,
  disabled,
  label,
  onSeek,
}: Pick<TransportProps, 'usePlayhead' | 'onSeek'> & {
  duration: number;
  disabled: boolean;
  label: string;
}) {
  const time = usePlayhead();
  return (
    <Slider
      size="1"
      min={0}
      max={duration}
      step={0.001}
      value={[Math.min(time, duration)]}
      onValueChange={([value]) => onSeek(value)}
      disabled={disabled}
      aria-label={label}
    />
  );
}

/**
 * The clip transport along the bottom edge: the clip picker, play / loop / speed and the
 * timeline, folded to a pill. The stage supplies the playback and what the presses do. The
 * timeline row is there with or without a clip, so picking the first one moves nothing.
 */
export function Transport({
  clip,
  playing,
  loop,
  duration,
  open,
  onOpenChange,
  onPlaying,
  onLoop,
  onSeek,
  usePlayhead,
  clipPicker,
  speed,
  extras,
}: TransportProps) {
  const [clipMenuOpen, setClipMenuOpen] = useState(false);
  const resumeAfterScrubRef = useRef(false);
  const m = useMessages();
  const t = m.transport;

  const maxDuration = Math.max(duration, 0.001);
  const tickBackground =
    duration > 0
      ? `repeating-linear-gradient(to right, rgba(255,255,255,0.22) 0 1px, transparent 1px ${100 / duration}%)`
      : 'none';

  const renderClipPopover = (trigger: ReactNode) => (
    <Popover.Root open={clipMenuOpen} onOpenChange={setClipMenuOpen}>
      <Popover.Trigger>{trigger}</Popover.Trigger>
      <Popover.Content
        className="hgrp-cmdk-popover hgrp-clip-browser-popover"
        side="top"
        align="start"
        sideOffset={8}
      >
        {clipPicker(() => setClipMenuOpen(false))}
      </Popover.Content>
    </Popover.Root>
  );

  const playButton = (size: 12 | 13, radius?: 'full') => (
    <Tooltip content={playing ? m.common.pause : m.common.play}>
      <IconButton
        size="1"
        variant="solid"
        color="amber"
        radius={radius}
        onClick={() => onPlaying(!playing)}
        aria-label={playing ? m.common.pause : m.common.play}
      >
        {playing ? <Pause size={size} /> : <Play size={size} />}
      </IconButton>
    </Tooltip>
  );

  const resume = () => {
    if (resumeAfterScrubRef.current) onPlaying(true);
    resumeAfterScrubRef.current = false;
  };

  if (!open) {
    return (
      <footer className="hgrp-transport-wrap">
        <div className="hgrp-transport-mini hgrp-glass-panel">
          {playButton(12, 'full')}

          {renderClipPopover(
            <button type="button" className="hgrp-transport-mini-clip" aria-label={t.selectClip}>
              <Film size={12} style={{ flexShrink: 0, color: 'var(--hgrp-accent)' }} />
              <span className="hgrp-clip-trigger-name">{clip || t.bindPose}</span>
            </button>,
          )}

          <span className="hgrp-mono" style={{ fontSize: 11, color: 'var(--hgrp-text-muted)' }}>
            <PlayheadClock usePlayhead={usePlayhead} />
          </span>

          <Tooltip content={t.expand}>
            <IconButton
              size="1"
              variant="ghost"
              color="gray"
              onClick={() => onOpenChange(true)}
              aria-label={t.expandLabel}
            >
              <ChevronUp size={13} />
            </IconButton>
          </Tooltip>
        </div>
      </footer>
    );
  }

  return (
    <footer className="hgrp-transport-wrap">
      <div className="hgrp-transport hgrp-glass-panel">
        <div className="hgrp-transport-row">
          {renderClipPopover(
            <button type="button" className="hgrp-clip-trigger" aria-label={t.selectClip}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <Film size={13} style={{ flexShrink: 0, color: 'var(--hgrp-accent)' }} />
                <span className="hgrp-clip-trigger-name">{clip || t.bindPose}</span>
              </span>
              <ChevronsUpDown size={13} style={{ flexShrink: 0, opacity: 0.65 }} />
            </button>,
          )}

          {extras}

          <div className="hgrp-transport-controls">
            {playButton(13)}

            <Tooltip content={loop ? t.loopOn : t.loopOff}>
              <ToggleIconButton
                size="1"
                pressed={loop}
                color="amber"
                onClick={() => onLoop(!loop)}
                aria-label={t.loopLabel}
              >
                <Repeat size={13} />
              </ToggleIconButton>
            </Tooltip>

            {speed && (
              <SegmentedControl.Root
                size="1"
                value={String(speed.value)}
                onValueChange={(value) => speed.onChange(Number(value))}
              >
                {SPEEDS.map((option) => (
                  <SegmentedControl.Item key={option} value={String(option)}>
                    {option}×
                  </SegmentedControl.Item>
                ))}
              </SegmentedControl.Root>
            )}

            <Tooltip content={t.collapse}>
              <IconButton
                size="1"
                variant="ghost"
                color="gray"
                className="hgrp-transport-collapse"
                onClick={() => onOpenChange(false)}
                aria-label={t.collapseLabel}
              >
                <ChevronDown size={14} />
              </IconButton>
            </Tooltip>
          </div>
        </div>

        <div className="hgrp-timeline-row">
          <div
            className="hgrp-timeline-slider-wrap"
            onPointerDown={() => {
              resumeAfterScrubRef.current = playing;
              if (playing) onPlaying(false);
            }}
            onPointerUp={resume}
            onPointerCancel={resume}
          >
            <PlayheadSlider
              usePlayhead={usePlayhead}
              duration={maxDuration}
              disabled={duration <= 0}
              label={t.timeline}
              onSeek={onSeek}
            />
            <div className="hgrp-timeline-ticks" style={{ background: tickBackground }} />
          </div>
          <span className="hgrp-time-readout hgrp-mono">
            <PlayheadClock usePlayhead={usePlayhead} /> / {formatClock(duration)}
          </span>
        </div>
      </div>
    </footer>
  );
}
