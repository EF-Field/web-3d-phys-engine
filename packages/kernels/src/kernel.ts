import type { Block, KernelModule } from './module';

/** What a word of a kernel's params holds: a number, a whole number or an address. */
export type Word = 'f32' | 'i32' | 'address';

/**
 * A kernel's params in the order the module reads them (the `#[repr(C)]` struct of the same
 * kernel in `crate/src`): each a word, or a run of them. Every word is four bytes, so a
 * param's place is the count of words before it.
 */
export type ParamLayout = Readonly<Record<string, Word | readonly [Word, number]>>;

export type ParamValues<L extends ParamLayout> = {
  [K in keyof L]: L[K] extends readonly [Word, number] ? ArrayLike<number> : number;
};

/** A kernel of the module by its exported name, and the params it reads. */
export interface Kernel<L extends ParamLayout> {
  readonly name: string;
  readonly layout: L;
}

export function defineKernel<const L extends ParamLayout>(name: string, layout: L): Kernel<L> {
  return { name, layout };
}

/**
 * A kernel with a block of params of its own in a module: set what it works on (`set`), then
 * run it over rows (`run`), all of them or a run of rows at a time.
 */
export class KernelCall<L extends ParamLayout> {
  private readonly block: Block;
  private readonly places = new Map<keyof L, { word: Word; at: number; length: number }>();

  constructor(
    private readonly module: KernelModule,
    readonly kernel: Kernel<L>,
  ) {
    let words = 0;
    for (const name in kernel.layout) {
      const param = kernel.layout[name];
      const [word, length] = typeof param === 'string' ? [param, 1] : param;
      this.places.set(name, { word, at: words, length });
      words += length;
    }
    // The module reads the params by its own struct: the two must agree word for word
    if (words !== module.words(kernel.name)) {
      throw new Error(
        `kernels: ${kernel.name} is declared with ${words} words of params, the module reads ${module.words(kernel.name)}`,
      );
    }
    this.block = module.take(words * 4);
  }

  /** Sets the params named in `values`; the others keep what they hold. */
  set(values: Partial<ParamValues<L>>): this {
    const floats = this.block.f32();
    const wholes = this.block.i32();
    for (const name in values) {
      const { word, at, length } = this.places.get(name)!;
      const value = values[name] as number | ArrayLike<number>;
      for (let k = 0; k < length; k++) {
        const one = typeof value === 'number' ? value : value[k];
        if (word === 'f32') floats[at + k] = one;
        else wholes[at + k] = one;
      }
    }
    return this;
  }

  /** Works on the rows `from` up to `to`, whole quads. */
  run(from: number, to: number): void {
    this.module.run(this.kernel.name, this.block.address, from, to);
  }

  release(): void {
    this.block.release();
  }
}

/**
 * `rows` rows (whole quads) cut into at most `parts` runs of about the same length, each whole
 * quads: no row's result depends on another's, so each run may be worked on by itself.
 */
export function cutRows(rows: number, parts: number, quad: number): [from: number, to: number][] {
  const quads = rows / quad;
  const runs: [number, number][] = [];
  const count = Math.max(1, Math.min(parts, quads));
  for (let part = 0; part < count; part++) {
    const from = Math.floor((part * quads) / count) * quad;
    const to = Math.floor(((part + 1) * quads) / count) * quad;
    if (to > from) runs.push([from, to]);
  }
  return runs;
}
