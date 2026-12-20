import { Select } from '@radix-ui/themes';
import { Transport } from '../../workbench/Transport';
import { ClipBrowser } from './ClipBrowser';
import { EmotionPicker } from './EmotionPicker';
import {
  seekPlayback,
  selectClipState,
  selectSubjectClip,
  setPlaybackLoop,
  setPlaybackPlaying,
  setPlaybackSpeed,
  setTransportOpen,
} from '../store';
import { useMessages } from './messages';
import { usePlayheadTime, useText, useWorkbench } from './hooks';

// 'Base Layer.Weapon.FromEquip' -> 'Weapon.FromEquip': the layer is the same for every state
function stateLabel(state: string): string {
  const dot = state.indexOf('.');
  return dot >= 0 ? state.slice(dot + 1) : state;
}

export function TransportBar() {
  const subjectId = useWorkbench((state) => state.subjectId);
  const subjectName = useWorkbench((state) => state.subjectName);
  const clips = useWorkbench((state) => state.clips);
  const playback = useWorkbench((state) => state.playback);
  const open = useWorkbench((state) => state.layout.transportOpen);
  const t = useMessages().transport;
  const tx = useText();

  if (!subjectId) {
    return null;
  }

  return (
    <Transport
      clip={playback.clip}
      playing={playback.playing}
      loop={playback.loop}
      duration={playback.duration}
      open={open}
      onOpenChange={setTransportOpen}
      onPlaying={setPlaybackPlaying}
      onLoop={setPlaybackLoop}
      onSeek={seekPlayback}
      usePlayhead={usePlayheadTime}
      speed={{ value: playback.speed, onChange: setPlaybackSpeed }}
      clipPicker={(close) => (
        <ClipBrowser
          clips={clips}
          subjectName={subjectName ? tx(subjectName) : ''}
          currentClip={playback.clip}
          onSelect={(name) => {
            void selectSubjectClip(name);
            close();
          }}
        />
      )}
      extras={
        <>
          {playback.states.length > 1 && (
            <Select.Root
              size="1"
              value={String(playback.state)}
              onValueChange={(value) => selectClipState(Number(value))}
            >
              <Select.Trigger
                variant="ghost"
                className="hgrp-clip-state"
                title={t.stateHint}
                aria-label={t.stateLabel}
              />
              <Select.Content position="popper">
                {playback.states.map((state, index) => (
                  <Select.Item key={state} value={String(index)}>
                    {stateLabel(state)}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          )}
          <EmotionPicker subjectId={subjectId} />
        </>
      }
    />
  );
}
