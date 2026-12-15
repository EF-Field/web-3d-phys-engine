/** What the kernels' WebAssembly module exports beside the kernels themselves. */
interface ModuleExports {
  memory: WebAssembly.Memory;
  kernels_quad(): number;
  kernels_alloc(bytes: number): number;
  kernels_free(block: number, bytes: number): void;
}

type KernelEntry = (params: number, from: number, to: number) => void;

/**
 * A stretch of the module's memory, zeroed when taken: a table's planes, a kernel's params, a
 * grid or a lookup table a kernel reads. Its views are made anew whenever asked for, since the
 * memory growing leaves earlier views of it empty; keep none across a call that may take memory.
 */
export class Block {
  constructor(
    private readonly module: KernelModule,
    readonly address: number,
    readonly bytes: number,
  ) {}

  f32(offset = 0, length = (this.bytes - offset) >> 2): Float32Array {
    return new Float32Array(this.module.memory.buffer, this.address + offset, length);
  }

  i32(offset = 0, length = (this.bytes - offset) >> 2): Int32Array {
    return new Int32Array(this.module.memory.buffer, this.address + offset, length);
  }

  u8(offset = 0, length = this.bytes - offset): Uint8Array {
    return new Uint8Array(this.module.memory.buffer, this.address + offset, length);
  }

  release(): void {
    this.module.release(this);
  }
}

/**
 * The batch kernels: one instance of the prebuilt module (`wasm/kernels.wasm`, built from
 * `crate/` by `pnpm build:wasm`) with its own memory. Tables, params and what the kernels look
 * up all live in that memory (`take`), so a kernel call passes nothing but addresses.
 */
export class KernelModule {
  /** Rows a kernel takes at once: a run of rows begins and ends on a multiple of it. */
  readonly quad: number;
  readonly memory: WebAssembly.Memory;
  private readonly exports: ModuleExports & Record<string, unknown>;

  private constructor(instance: WebAssembly.Instance) {
    this.exports = instance.exports as ModuleExports & Record<string, unknown>;
    this.memory = this.exports.memory;
    this.quad = this.exports.kernels_quad();
  }

  /** The module of `source`: the bytes of the prebuilt file, or the module compiled from them. */
  static async instantiate(source: BufferSource | WebAssembly.Module): Promise<KernelModule> {
    const module =
      source instanceof WebAssembly.Module ? source : await WebAssembly.compile(source);
    return new KernelModule(await WebAssembly.instantiate(module, {}));
  }

  /** `bytes` bytes of the module's memory, zeroed. */
  take(bytes: number): Block {
    const address = this.exports.kernels_alloc(bytes);
    if (address === 0) throw new Error(`kernels: no memory for ${bytes} bytes`);
    return new Block(this, address, bytes);
  }

  release(block: Block): void {
    this.exports.kernels_free(block.address, block.bytes);
  }

  /** `rows` rounded up to whole quads: the rows a kernel covers to work on the first `rows`. */
  quads(rows: number): number {
    return Math.ceil(rows / this.quad) * this.quad;
  }

  /** The 4-byte words the module reads kernel `name`'s params as. */
  words(name: string): number {
    const words = this.exports[`${name}_words`];
    if (typeof words !== 'function') throw new Error(`kernels: the module has no kernel ${name}`);
    return (words as () => number)();
  }

  /** Runs kernel `name` with the params at `params` over the rows `from` up to `to`. */
  run(name: string, params: number, from: number, to: number): void {
    if (from % this.quad !== 0 || to % this.quad !== 0) {
      throw new Error(`kernels: rows ${from} to ${to} are not whole quads`);
    }
    (this.exports[name] as KernelEntry)(params, from, to);
  }
}
