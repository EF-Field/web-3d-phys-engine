import { Button } from '@radix-ui/themes';
import { Camera, Circle, Film, Play, Square, Trash2, Upload, Wand2, X } from 'lucide-react';
import { useEffect } from 'react';
import { KEY_COLORS, type KeyColorId } from '../../../capture/keyColors';
import { formatBytes } from '../../../capture/memory';
import type { ExportFormat } from '../../../capture/formats';
import {
  type CaptureBackgroundKind,
  cancelReplayRender,
  deleteReplay,
  discardPreparedReplay,
  formatKeepsAlpha,
  FRAME_RATES,
  prepareReplay,
  recommendKey,
  refreshFormats,
  renderPreparedReplay,
  setCaptureOption,
  startLiveRecording,
  startOperationRecording,
  stopLiveRecording,
  stopOperationRecording,
  takeScreenshot,
} from '../capture';
import {
  LazyAccordion,
  type SectionDefinition,
  SelectField,
  SwitchField,
} from '../../workbench/ControlFields';
import { useCapture, useWorkbench } from './hooks';
import { useMessages } from './messages';

const BACKGROUNDS: readonly CaptureBackgroundKind[] = ['scene', 'transparent', 'key'];

function seconds(value: number): string {
  return value.toFixed(1);
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

export function ExportTab() {
  const t = useMessages().exporting;
  const background = useCapture((state) => state.background);
  const keyColor = useCapture((state) => state.keyColor);
  const keyShares = useCapture((state) => state.keyShares);
  const keepBackdrop = useCapture((state) => state.keepBackdrop);
  const format = useCapture((state) => state.format);
  const formats = useCapture((state) => state.formats);
  const frameRate = useCapture((state) => state.frameRate);
  const phase = useCapture((state) => state.phase);
  const error = useCapture((state) => state.error);
  const busy = phase !== 'idle';

  useEffect(() => {
    void refreshFormats();
  }, []);

  const sections: SectionDefinition[] = [
    {
      id: 'picture',
      title: t.picture,
      defaultOpen: true,
      render: () => (
        <div className="hgrp-field-list">
          <SelectField
            label={t.background}
            value={background}
            options={BACKGROUNDS.map((value) => ({ value, label: t.backgrounds[value] }))}
            onValueChange={(value) =>
              setCaptureOption({ background: value as CaptureBackgroundKind })
            }
          />
          {background === 'key' && (
            <SelectField
              label={t.keyColor}
              value={keyColor}
              options={KEY_COLORS.map((key) => ({ value: key.id, label: t.keyColors[key.id] }))}
              onValueChange={(value) => setCaptureOption({ keyColor: value as KeyColorId })}
            />
          )}
          {background !== 'scene' && (
            <SwitchField
              label={t.keepBackdrop}
              checked={keepBackdrop}
              onCheckedChange={(checked) => setCaptureOption({ keepBackdrop: checked })}
            />
          )}
          <div className="hgrp-action-grid">
            <Button size="1" variant="soft" disabled={busy} onClick={() => void takeScreenshot()}>
              <Camera size={12} />
              {t.screenshot}
            </Button>
            <Button
              size="1"
              variant="soft"
              color="gray"
              disabled={busy}
              title={t.recommendHint}
              onClick={() => void recommendKey()}
            >
              <Wand2 size={12} />
              {t.recommend}
            </Button>
          </div>
          {keyShares && (
            <div className="hgrp-readout-pill">
              {t.keyShares(
                percent(keyShares.green),
                percent(keyShares.blue),
                percent(keyShares.magenta),
              )}
            </div>
          )}
          <div className="hgrp-readout-pill">{t.backgroundHint}</div>
        </div>
      ),
    },
    {
      id: 'video',
      title: t.video,
      defaultOpen: true,
      render: () => (
        <div className="hgrp-field-list">
          <SelectField
            label={t.format}
            value={format}
            options={formats.map((value) => ({ value, label: t.formats[value] }))}
            onValueChange={(value) => setCaptureOption({ format: value as ExportFormat })}
          />
          <SelectField
            label={t.frameRate}
            value={String(frameRate)}
            options={FRAME_RATES.map((rate) => ({ value: String(rate), label: `${rate} fps` }))}
            onValueChange={(value) => setCaptureOption({ frameRate: Number(value) })}
          />
          {background === 'transparent' && formats.length > 0 && !formatKeepsAlpha(format) && (
            <div className="hgrp-readout-pill">{t.alphaFormatHint}</div>
          )}
        </div>
      ),
    },
    {
      id: 'live',
      title: t.live,
      render: () => <LiveSection />,
    },
    {
      id: 'operations',
      title: t.operations,
      defaultOpen: true,
      render: () => <OperationsSection />,
    },
  ];

  return (
    <div className="hgrp-section-stack">
      {error && <div className="hgrp-readout-pill hgrp-capture-error">{error}</div>}
      <LazyAccordion sections={sections} />
    </div>
  );
}

function MemoryReadout() {
  const t = useMessages().exporting;
  const memory = useCapture((state) => state.memory);
  if (!memory) return null;
  return (
    <div className="hgrp-readout-pill">
      {t.memory(formatBytes(memory.bytes), memory.source === 'heap')}
    </div>
  );
}

function LiveSection() {
  const t = useMessages().exporting;
  const phase = useCapture((state) => state.phase);
  const live = useCapture((state) => state.live);
  const everyFrame = useCapture((state) => state.everyFrame);
  return (
    <div className="hgrp-field-list">
      <div className="hgrp-readout-pill">{t.liveHint}</div>
      <SwitchField
        label={t.everyFrame}
        checked={everyFrame}
        onCheckedChange={(checked) => setCaptureOption({ everyFrame: checked })}
      />
      <div className="hgrp-readout-pill">{t.everyFrameHint}</div>
      <div className="hgrp-action-grid">
        {phase === 'live' ? (
          <Button size="1" variant="soft" color="red" onClick={() => void stopLiveRecording()}>
            <Square size={12} />
            {t.stopLive}
          </Button>
        ) : (
          <Button
            size="1"
            variant="soft"
            disabled={phase !== 'idle'}
            onClick={() => void startLiveRecording()}
          >
            <Circle size={12} />
            {t.startLive}
          </Button>
        )}
      </div>
      {live && (
        <>
          <div className="hgrp-readout-pill">
            {t.liveStats(seconds(live.seconds), live.frames, live.dropped)}
          </div>
          <div className="hgrp-readout-pill">{t.written(formatBytes(live.bytes), live.queued)}</div>
          {everyFrame && (
            <div className="hgrp-readout-pill">{t.liveSpeed(live.speed.toFixed(2))}</div>
          )}
        </>
      )}
      {phase === 'live' && <MemoryReadout />}
    </div>
  );
}

function OperationsSection() {
  const t = useMessages().exporting;
  const phase = useCapture((state) => state.phase);
  const recorded = useCapture((state) => state.recorded);
  const replays = useCapture((state) => state.replays);
  const replay = useCapture((state) => state.replay);
  const render = useCapture((state) => state.render);
  const divergence = useCapture((state) => state.divergence);
  const anyone = useWorkbench((state) => state.subjectName !== undefined);
  return (
    <div className="hgrp-field-list">
      <div className="hgrp-readout-pill">{t.operationsHint}</div>
      <div className="hgrp-action-grid">
        {phase === 'recording' ? (
          <Button size="1" variant="soft" color="red" onClick={() => void stopOperationRecording()}>
            <Square size={12} />
            {t.stopRecording}
          </Button>
        ) : (
          <Button
            size="1"
            variant="soft"
            disabled={phase !== 'idle' || !anyone}
            onClick={() => void startOperationRecording()}
          >
            <Circle size={12} />
            {t.startRecording}
          </Button>
        )}
      </div>
      {phase === 'starting' && <div className="hgrp-readout-pill">{t.starting}</div>}
      {phase === 'recording' && (
        <div className="hgrp-readout-pill">{t.recording(seconds(recorded))}</div>
      )}
      {phase === 'replayReady' && replay && (
        <>
          <div className="hgrp-readout-pill">{t.ready(replay.label)}</div>
          <div className="hgrp-action-grid">
            <Button size="1" variant="solid" onClick={() => void renderPreparedReplay()}>
              <Film size={12} />
              {t.render}
            </Button>
            <Button size="1" variant="soft" color="gray" onClick={discardPreparedReplay}>
              <X size={12} />
              {t.discard}
            </Button>
          </div>
        </>
      )}
      {phase === 'rendering' && (
        <>
          {render && (
            <div className="hgrp-readout-pill">
              {t.rendering(seconds(render.time), seconds(render.duration), render.frames)}
            </div>
          )}
          <div className="hgrp-action-grid">
            <Button size="1" variant="soft" color="red" onClick={cancelReplayRender}>
              <X size={12} />
              {t.cancel}
            </Button>
          </div>
          <MemoryReadout />
        </>
      )}
      {divergence !== undefined && (
        <div className="hgrp-readout-pill">
          {divergence === 'none' ? t.rendered : t.diverged(divergence.renderStep)}
        </div>
      )}
      <div className="hgrp-field-label">{t.runs}</div>
      {replays.length === 0 && <div className="hgrp-readout-pill">{t.noRuns}</div>}
      {replays.map((entry) => (
        <div key={entry.id} className="hgrp-capture-run">
          <span className="hgrp-capture-run-label">
            {t.run(
              entry.label,
              seconds(entry.duration),
              new Date(entry.recordedAt).toLocaleString(),
            )}
          </span>
          <Button
            size="1"
            variant="soft"
            disabled={phase !== 'idle' && phase !== 'replayReady'}
            title={t.prepareHint}
            onClick={() => void prepareReplay(entry.id)}
          >
            {replay?.id === entry.id ? <Play size={12} /> : <Upload size={12} />}
            {t.prepare}
          </Button>
          <Button
            size="1"
            variant="ghost"
            color="gray"
            disabled={phase === 'rendering'}
            onClick={() => void deleteReplay(entry.id)}
          >
            <Trash2 size={12} />
          </Button>
        </div>
      ))}
    </div>
  );
}
