import { analyzeSpeech, type SpeechTrack } from '@animation/facial/lipSync';

const tracks = new WeakMap<AudioBuffer, SpeechTrack>();

/** What a recorded voice says, for the mouth; worked out on first asking. */
export function speechOf(buffer: AudioBuffer): SpeechTrack {
  let track = tracks.get(buffer);
  if (!track) {
    track = analyzeSpeech(buffer.getChannelData(0), buffer.sampleRate);
    tracks.set(buffer, track);
  }
  return track;
}
