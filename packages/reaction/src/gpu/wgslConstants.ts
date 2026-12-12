import { Physics } from '@physics';

/** A number as a WGSL f32 literal. */
export function float(value: number): string {
  const text = String(value);
  return /[.e]/.test(text) ? text : `${text}.0`;
}

/** The kernels' copy of the physical constants (Physics.const), one f32 `const` each. */
export const PHYSICS_WGSL = `${Object.entries(Physics.const)
  .map(([name, value]) => `const ${name}: f32 = ${float(value)};`)
  .join('\n')}\n`;
