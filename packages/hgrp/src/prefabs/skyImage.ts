import type { EquirectImage } from '@renderer/assets/hdr';

// The faces +x −x +y −y +z −z as a cubemap is sampled (WebGPU, Cubemap face selection): a
// direction's larger component picks the face, the two others over it say where on it
function faceOf(x: number, y: number, z: number): [face: number, s: number, t: number] {
  const [ax, ay, az] = [Math.abs(x), Math.abs(y), Math.abs(z)];
  if (ax >= ay && ax >= az) return x > 0 ? [0, -z / ax, -y / ax] : [1, z / ax, -y / ax];
  if (ay >= az) return y > 0 ? [2, x / ay, z / ay] : [3, x / ay, -z / ay];
  return z > 0 ? [4, x / az, -y / az] : [5, -x / az, -y / az];
}

function fromHalf(h: number): number {
  const sign = h & 0x8000 ? -1 : 1;
  const exponent = (h >> 10) & 0x1f;
  const mantissa = h & 0x3ff;
  if (exponent === 0) return sign * mantissa * 2 ** -24;
  return sign * (1 + mantissa / 1024) * 2 ** (exponent - 15);
}

/**
 * The first level of a cubemap of RGBA half floats as the panorama an environment is given as: as
 * many texels round the horizon as the cube has.
 */
export function equirectOf(bytes: Uint8Array, size: number): EquirectImage {
  const texels = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = size * 4;
  const height = size * 2;
  const data = new Float32Array(width * height * 4);
  const read = (face: number, column: number, row: number, k: number) =>
    fromHalf(texels.getUint16(((face * size + row) * size + column) * 8 + k * 2, true));
  const clamp = (v: number) => Math.min(Math.max(v, 0), size - 1);
  for (let y = 0; y < height; y++) {
    const polar = ((y + 0.5) / height) * Math.PI;
    for (let x = 0; x < width; x++) {
      // Where the environment bake reads a panorama's texel from
      const around = ((x + 0.5) / width - 0.5) * 2 * Math.PI;
      const [dx, dy, dz] = [
        Math.sin(polar) * Math.cos(around),
        Math.cos(polar),
        Math.sin(polar) * Math.sin(around),
      ];
      const [face, s, t] = faceOf(dx, dy, dz);
      const u = (s * 0.5 + 0.5) * size - 0.5;
      const v = (t * 0.5 + 0.5) * size - 0.5;
      const [c, r] = [Math.floor(u), Math.floor(v)];
      const [fu, fv] = [u - c, v - r];
      const [c0, c1, r0, r1] = [clamp(c), clamp(c + 1), clamp(r), clamp(r + 1)];
      const o = (y * width + x) * 4;
      for (let k = 0; k < 3; k++) {
        data[o + k] =
          (read(face, c0, r0, k) * (1 - fu) + read(face, c1, r0, k) * fu) * (1 - fv) +
          (read(face, c0, r1, k) * (1 - fu) + read(face, c1, r1, k) * fu) * fv;
      }
      data[o + 3] = 1;
    }
  }
  return { width, height, data };
}
