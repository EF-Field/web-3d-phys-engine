import type { PickMemory, SoundEvents } from './events';

// Files read at once while a bank is filled: what is on stage loads meanwhile
const READS = 8;

/** Reads a sound file's bytes; undefined for one there is none of. */
export type SoundFiles = (file: string) => Promise<Uint8Array> | undefined;

/**
 * A set of sound events and the files they play, as whoever sounds by them carries it. The files
 * are kept as they come, compressed; SoundPlayer decodes them as they are asked for.
 */
export class SoundBank {
  readonly memory: PickMemory = new WeakMap();
  private readonly reads = new Map<string, Promise<Uint8Array | undefined>>();

  constructor(
    readonly name: string,
    readonly events: SoundEvents,
    private readonly files: SoundFiles,
  ) {}

  /** A file's bytes, read once; undefined where it cannot be had. */
  read(file: string): Promise<Uint8Array | undefined> {
    let read = this.reads.get(file);
    if (!read) {
      read = Promise.resolve(this.files(file)).catch((error: unknown) => {
        console.warn(`${this.name}: no sound ${file}`, error);
        return undefined;
      });
      this.reads.set(file, read);
    }
    return read;
  }

  /** Reads `files` ahead, so that the first time they are heard is on time. */
  async load(files: Iterable<string>): Promise<void> {
    const left = [...files];
    const worker = async () => {
      for (let file = left.shift(); file !== undefined; file = left.shift()) await this.read(file);
    };
    await Promise.all(Array.from({ length: READS }, worker));
  }
}
