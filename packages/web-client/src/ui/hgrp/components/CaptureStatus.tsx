import { Button } from '@radix-ui/themes';
import { Film, Square, X } from 'lucide-react';
import {
  cancelReplayRender,
  discardPreparedReplay,
  renderPreparedReplay,
  stopLiveRecording,
  stopOperationRecording,
} from '../capture';
import { useCapture } from './hooks';
import { useMessages } from './messages';

// What is being captured, on top of the viewport whichever inspector tab is open: a recording
// must be stoppable while playing, and a scene that takes no input (a run loaded or rendering)
// must say so, or it reads as broken. The viewport is framed in the capture's colour meanwhile.
export function CaptureStatus() {
  const t = useMessages().exporting;
  const phase = useCapture((state) => state.phase);
  const recorded = useCapture((state) => state.recorded);
  const live = useCapture((state) => state.live);
  const render = useCapture((state) => state.render);
  const replay = useCapture((state) => state.replay);
  if (phase === 'recording') {
    return (
      <Framed tone="record">
        <span className="hgrp-capture-dot" />
        <span className="hgrp-capture-text">
          <strong>{t.recording(recorded.toFixed(1))}</strong>
          <span>{t.recordingHint}</span>
        </span>
        <Button size="1" variant="soft" color="red" onClick={() => void stopOperationRecording()}>
          <Square size={11} />
          {t.stopRecording}
        </Button>
      </Framed>
    );
  }
  if (phase === 'live') {
    return (
      <Framed tone="record">
        <span className="hgrp-capture-dot" />
        <span>
          {live ? t.liveStats(live.seconds.toFixed(1), live.frames, live.dropped) : t.live}
        </span>
        <Button size="1" variant="soft" color="red" onClick={() => void stopLiveRecording()}>
          <Square size={11} />
          {t.stopLive}
        </Button>
      </Framed>
    );
  }
  if (phase === 'replayReady') {
    return (
      <Framed tone="replay">
        <span className="hgrp-capture-text">
          <strong>{t.replayLoaded(replay?.label ?? '')}</strong>
          <span>{t.replayLoadedHint}</span>
        </span>
        <Button size="1" variant="solid" onClick={() => void renderPreparedReplay()}>
          <Film size={11} />
          {t.render}
        </Button>
        <Button size="1" variant="soft" color="gray" onClick={discardPreparedReplay}>
          <X size={11} />
          {t.discard}
        </Button>
      </Framed>
    );
  }
  if (phase === 'rendering') {
    return (
      <Framed tone="replay">
        <span className="hgrp-capture-text">
          <strong>
            {render
              ? t.rendering(render.time.toFixed(1), render.duration.toFixed(1), render.frames)
              : t.render}
          </strong>
          <span>{t.renderingHint}</span>
        </span>
        <Button size="1" variant="soft" color="red" onClick={cancelReplayRender}>
          <X size={11} />
          {t.cancel}
        </Button>
      </Framed>
    );
  }
  if (phase === 'starting') {
    return <Framed tone="replay">{t.starting}</Framed>;
  }
  return null;
}

function Framed({ tone, children }: { tone: 'record' | 'replay'; children: React.ReactNode }) {
  return (
    <>
      <div className={`hgrp-capture-frame hgrp-capture-frame-${tone}`} />
      <div className="hgrp-capture-status hgrp-glass-panel">{children}</div>
    </>
  );
}
