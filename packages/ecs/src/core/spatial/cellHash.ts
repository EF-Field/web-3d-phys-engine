/**
 * The hash of a cell's coordinates. Neighbouring cells' coordinates differ in their low bits
 * only: mixed through to the high ones (a 32-bit finalizer), or linear probing runs long chains
 * over a dense block of cells.
 */
export function cellHash(ix: number, iy: number, iz: number): number {
  let h = Math.imul(ix, 0x9e3779b1) ^ Math.imul(iy, 0x85ebca77) ^ Math.imul(iz, 0xc2b2ae3d);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return h ^ (h >>> 16);
}
