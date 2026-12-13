import type { Box } from './geometry';

/**
 * The pairs (a < b, in that order) of the boxes that lie within reach of each other: those
 * whose widest gap between the two is along x or z and no more than `side`, or along y and no
 * more than `top`. Found through a grid of the boxes' middles, so what it costs goes by how
 * many boxes lie near each and not by how many there are. The grid's cells are as wide as the
 * largest box: one much larger than the rest brings every box near every other.
 */
export function nearPairs(
  boxes: readonly Box[],
  side: number,
  top: number,
  visit: (a: number, b: number) => void,
): void {
  const count = boxes.length;
  if (count < 2) return;
  const within = (a: number, b: number): boolean => {
    const one = boxes[a];
    const other = boxes[b];
    const x = Math.abs(one.center[0] - other.center[0]) - (one.size[0] + other.size[0]) / 2;
    const y = Math.abs(one.center[1] - other.center[1]) - (one.size[1] + other.size[1]) / 2;
    const z = Math.abs(one.center[2] - other.center[2]) - (one.size[2] + other.size[2]) / 2;
    return y > x && y > z ? y <= top : x <= side && z <= side;
  };
  let cell = 1e-6;
  for (const { size } of boxes) cell = Math.max(cell, size[0], size[1], size[2]);
  // Two middles are no further apart along an axis than the gap there and a cell's width
  const beside = Math.ceil(side / cell) + 2;
  const above = Math.max(Math.ceil(top / cell), Math.ceil(side / cell)) + 2;
  // Few boxes, or a reach that takes in more cells than there are boxes: every pair is as cheap
  if (count <= 16 || !((2 * beside + 1) ** 2 < count)) {
    for (let a = 0; a < count; a++) {
      for (let b = a + 1; b < count; b++) if (within(a, b)) visit(a, b);
    }
    return;
  }
  const ix = new Int32Array(count);
  const iy = new Int32Array(count);
  const iz = new Int32Array(count);
  // By layer (cells along y), then by cell of the layer: the boxes whose middle is there
  const layers = new Map<number, Map<number, number[]>>();
  const key = (x: number, z: number): number => x * 0x100000 + z;
  let lowX = Infinity;
  let lowZ = Infinity;
  for (const { center } of boxes) {
    lowX = Math.min(lowX, center[0]);
    lowZ = Math.min(lowZ, center[2]);
  }
  boxes.forEach(({ center }, index) => {
    ix[index] = Math.floor((center[0] - lowX) / cell);
    iy[index] = Math.floor(center[1] / cell);
    iz[index] = Math.floor((center[2] - lowZ) / cell);
    let layer = layers.get(iy[index]);
    if (!layer) layers.set(iy[index], (layer = new Map()));
    const at = key(ix[index], iz[index]);
    const held = layer.get(at);
    if (held) held.push(index);
    else layer.set(at, [index]);
  });
  const near: number[] = [];
  for (let a = 0; a < count; a++) {
    near.length = 0;
    for (const [level, layer] of layers) {
      const up = Math.abs(level - iy[a]);
      if (up > above) continue;
      // Where the widest gap is along y, the gaps along x and z are no wider than it
      const around = Math.max(beside, up + 3);
      for (let x = ix[a] - around; x <= ix[a] + around; x++) {
        for (let z = iz[a] - around; z <= iz[a] + around; z++) {
          const held = layer.get(key(x, z));
          if (!held) continue;
          for (const b of held) if (b > a && within(a, b)) near.push(b);
        }
      }
    }
    near.sort((one, other) => one - other);
    for (const b of near) visit(a, b);
  }
}
