import {
  BufferTarget,
  canEncodeVideo,
  Mp4OutputFormat,
  Output,
  QUALITY_VERY_HIGH,
  StreamTarget,
  type StreamTargetChunk,
  type Target,
  VideoSample,
  VideoSampleSource,
  WebMOutputFormat,
} from 'mediabunny';
import type { CapturedFrame } from '@renderer/frame/capture';
import type { ImageWorkers } from '@renderer/capture/pool';
import { download, type ExportFormat, exportFormatInfo } from './formats';

/** The formats this browser can write at this size and rate. */
export async function availableFormats(
  width: number,
  height: number,
  frameRate: number,
): Promise<ExportFormat[]> {
  const size = evenSize(width, height);
  const options = { ...size, frameRate, quality: QUALITY_VERY_HIGH };
  const [avc, vp9, vp9Alpha] = await Promise.all([
    canEncodeVideo('avc', options),
    canEncodeVideo('vp9', options),
    canEncodeVideo('vp9', { ...options, alpha: 'keep' }),
  ]);
  const formats: ExportFormat[] = [];
  if (avc) formats.push('mp4-h264');
  if (vp9) formats.push('webm-vp9');
  if (vp9Alpha) formats.push('webm-vp9-alpha');
  // Written by the page itself, whatever the encoders offer
  formats.push('png-sequence');
  return formats;
}

/** Where a recording goes: a file (or a folder of files) the user picked, or memory. */
export type ExportDestination =
  | { kind: 'file'; handle: FileSystemFileHandle }
  | { kind: 'folder'; handle: FileSystemDirectoryHandle }
  | { kind: 'download'; name: string };

interface FilePickers {
  showSaveFilePicker?: (options: {
    suggestedName: string;
    types?: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<FileSystemFileHandle>;
  showDirectoryPicker?: (options: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
}

/**
 * Asks the user where the recording goes. Must run inside the click that started it (the
 * pickers need a user gesture). A browser without the pickers keeps the recording in memory and
 * downloads it at the end; the picker's own cancel rejects with an AbortError.
 */
export async function chooseDestination(
  format: ExportFormat,
  baseName: string,
): Promise<ExportDestination> {
  const pickers = window as Window & FilePickers;
  const info = exportFormatInfo(format);
  if (format === 'png-sequence') {
    if (pickers.showDirectoryPicker) {
      return { kind: 'folder', handle: await pickers.showDirectoryPicker({ mode: 'readwrite' }) };
    }
    throw new Error('A PNG sequence needs a folder to write into; this browser cannot pick one');
  }
  const name = `${baseName}.${info.extension}`;
  if (pickers.showSaveFilePicker) {
    const mime = info.extension === 'mp4' ? 'video/mp4' : 'video/webm';
    const handle = await pickers.showSaveFilePicker({
      suggestedName: name,
      types: [
        { description: info.extension.toUpperCase(), accept: { [mime]: [`.${info.extension}`] } },
      ],
    });
    return { kind: 'file', handle };
  }
  return { kind: 'download', name };
}

export interface SinkStats {
  frames: number;
  /** Bytes written to the destination so far (memory, for a download) */
  bytes: number;
  /** Frames handed to the encoder and not yet written out */
  queued: number;
}

/** Where captured frames go, one after the other, at a fixed rate. */
export interface FrameSink {
  readonly stats: SinkStats;
  /** Adds the frame shown from `time` seconds on; frames come in time order */
  add(frame: CapturedFrame, time: number): Promise<void>;
  finish(): Promise<void>;
  cancel(): Promise<void>;
}

export async function openSink(
  format: ExportFormat,
  destination: ExportDestination,
  frameRate: number,
  images: ImageWorkers,
): Promise<FrameSink> {
  if (format === 'png-sequence') {
    if (destination.kind !== 'folder') throw new Error('A PNG sequence is written into a folder');
    return new PngSequenceSink(destination.handle, images);
  }
  return VideoSink.open(format, destination, frameRate);
}

function evenSize(width: number, height: number): { width: number; height: number } {
  // 4:2:0 encoders work on 2x2 blocks
  return { width: width & ~1, height: height & ~1 };
}

function cropToEven(frame: CapturedFrame): CapturedFrame {
  const { width, height } = evenSize(frame.width, frame.height);
  if (width === frame.width && height === frame.height) return frame;
  const data = new Uint8Array(width * height * 4);
  for (let row = 0; row < height; row++) {
    const start = row * frame.width * 4;
    data.set(frame.data.subarray(start, start + width * 4), row * width * 4);
  }
  return { width, height, data };
}

class VideoSink implements FrameSink {
  readonly stats: SinkStats = { frames: 0, bytes: 0, queued: 0 };

  private constructor(
    private readonly output: Output,
    private readonly source: VideoSampleSource,
    private readonly frameRate: number,
    private readonly destination: ExportDestination,
    private readonly written: { bytes: number },
  ) {}

  static async open(
    format: Exclude<ExportFormat, 'png-sequence'>,
    destination: ExportDestination,
    frameRate: number,
  ): Promise<VideoSink> {
    const counter = { bytes: 0 };
    let target: Target;
    if (destination.kind === 'file') {
      const file = await destination.handle.createWritable();
      // Chunked: written to disk as it is encoded, so a long recording never sits in memory
      target = new StreamTarget(countingStream(file, counter), { chunked: true });
    } else {
      target = new BufferTarget();
    }
    const output = new Output({
      format:
        format === 'mp4-h264'
          ? // The index goes at the end: no second pass over a file already on disk
            new Mp4OutputFormat({ fastStart: false })
          : new WebMOutputFormat(),
      target,
    });
    const source = new VideoSampleSource({
      codec: format === 'mp4-h264' ? 'avc' : 'vp9',
      quality: QUALITY_VERY_HIGH,
      alpha: format === 'webm-vp9-alpha' ? 'keep' : 'discard',
      // A cut can land anywhere: a keyframe every second
      keyFrameInterval: 1,
    });
    output.addVideoTrack(source, { frameRate });
    const sink = new VideoSink(output, source, frameRate, destination, counter);
    await output.start();
    return sink;
  }

  async add(frame: CapturedFrame, time: number): Promise<void> {
    const even = cropToEven(frame);
    const sample = new VideoSample(even.data, {
      format: 'RGBA',
      codedWidth: even.width,
      codedHeight: even.height,
      timestamp: time,
      duration: 1 / this.frameRate,
    });
    this.stats.frames++;
    this.stats.queued++;
    try {
      // Resolves once the encoder and the writer can take more: the backpressure that keeps
      // frames from piling up in memory
      await this.source.add(sample);
    } finally {
      sample.close();
      this.stats.queued--;
    }
    this.stats.bytes = this.writtenBytes();
  }

  async finish(): Promise<void> {
    await this.output.finalize();
    this.stats.bytes = this.writtenBytes();
    if (this.destination.kind === 'download') {
      const buffer = (this.output.target as BufferTarget).buffer;
      if (buffer) download(new Blob([buffer]), this.destination.name);
    }
  }

  async cancel(): Promise<void> {
    await this.output.cancel();
  }

  private writtenBytes(): number {
    if (this.destination.kind === 'file') return this.written.bytes;
    return (this.output.target as BufferTarget).buffer?.byteLength ?? 0;
  }
}

// The file's stream, counting the bytes that pass on to it
function countingStream(
  file: FileSystemWritableFileStream,
  counter: { bytes: number },
): WritableStream<StreamTargetChunk> {
  const writer = file.getWriter();
  return new WritableStream<StreamTargetChunk>({
    async write(chunk) {
      await writer.write({ type: 'write', data: chunk.data, position: chunk.position });
      counter.bytes += chunk.data.byteLength;
    },
    async close() {
      await writer.close();
    },
    async abort(reason) {
      await writer.abort(reason);
    },
  });
}

// Frames encoded at once: enough to keep the engine's workers busy, few enough that the
// frames waiting for them stay a bounded amount of memory
const PNG_IN_FLIGHT = 4;

/**
 * Writes each frame as a numbered PNG file, encoded on the engine's workers. Several frames
 * are encoded at once; `add` returns as soon as there is room for the next.
 */
class PngSequenceSink implements FrameSink {
  readonly stats: SinkStats = { frames: 0, bytes: 0, queued: 0 };
  private readonly inFlight = new Set<Promise<void>>();
  private failure: unknown;

  constructor(
    private readonly folder: FileSystemDirectoryHandle,
    private readonly images: ImageWorkers,
  ) {}

  // A sequence is numbered frame by frame, without gaps: what an editor imports it by
  async add(frame: CapturedFrame): Promise<void> {
    this.check();
    while (this.inFlight.size >= PNG_IN_FLIGHT) await Promise.race(this.inFlight);
    this.check();
    const job = this.write(frame, this.stats.frames++).catch((error: unknown) => {
      this.failure ??= error;
    });
    this.inFlight.add(job);
    this.stats.queued = this.inFlight.size;
    void job.finally(() => {
      this.inFlight.delete(job);
      this.stats.queued = this.inFlight.size;
    });
  }

  private async write(frame: CapturedFrame, index: number): Promise<void> {
    const png = await this.images.encodePNG(frame, true);
    const file = await this.folder.getFileHandle(`frame_${String(index).padStart(5, '0')}.png`, {
      create: true,
    });
    const writable = await file.createWritable();
    await writable.write(png as Uint8Array<ArrayBuffer>);
    await writable.close();
    this.stats.bytes += png.byteLength;
  }

  private check(): void {
    if (this.failure !== undefined) throw this.failure;
  }

  async finish(): Promise<void> {
    await Promise.all(this.inFlight);
    this.check();
  }

  async cancel(): Promise<void> {
    await Promise.all(this.inFlight);
  }
}
