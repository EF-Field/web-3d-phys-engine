import { quat } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { mmdBezier, sampleVmdBone, sampleVmdIk, sampleVmdMorph } from '../sample';
import { readVmd } from '../vmd';

const sjis = new TextEncoder();

// The names in these fixtures are ASCII, which Shift-JIS encodes byte for byte
function fixed(text: string, size: number): Uint8Array {
  const out = new Uint8Array(size);
  out.set(sjis.encode(text).subarray(0, size));
  return out;
}

interface BoneKey {
  bone: string;
  frame: number;
  t: [number, number, number];
  r: [number, number, number, number];
  // x1, y1, x2, y2 per channel (x, y, z, rotation), 0..127
  curves?: number[][];
}

// A VMD as the authoring tool writes it: interpolation rows shifted by one byte, with the flag
// bytes of the first row overwritten
function writeVmd(
  bones: BoneKey[],
  morphs: { morph: string; frame: number; weight: number }[],
  ik: { frame: number; states: { name: string; enabled: boolean }[] }[],
): ArrayBuffer {
  const parts: Uint8Array[] = [fixed('Vocaloid Motion Data 0002', 30), fixed('fixture', 20)];
  const u32 = (value: number) => new Uint8Array(new Uint32Array([value]).buffer);
  const f32 = (...values: number[]) => new Uint8Array(new Float32Array(values).buffer);
  parts.push(u32(bones.length));
  for (const key of bones) {
    parts.push(fixed(key.bone, 15), u32(key.frame), f32(...key.t), f32(...key.r));
    const curves = key.curves ?? [0, 1, 2, 3].map(() => [20, 20, 107, 107]);
    const row = new Array<number>(16);
    for (let c = 0; c < 4; c++) {
      row[c] = curves[c][0];
      row[4 + c] = curves[c][1];
      row[8 + c] = curves[c][2];
      row[12 + c] = curves[c][3];
    }
    const bytes = new Uint8Array(64);
    for (let r = 0; r < 4; r++) for (let i = 0; i < 16; i++) bytes[r * 16 + i] = row[i + r] ?? 0;
    bytes[2] = 0;
    bytes[3] = 0;
    parts.push(bytes);
  }
  parts.push(u32(morphs.length));
  for (const key of morphs) parts.push(fixed(key.morph, 15), u32(key.frame), f32(key.weight));
  parts.push(u32(0), u32(0), u32(0)); // cameras, lights, shadows
  parts.push(u32(ik.length));
  for (const key of ik) {
    parts.push(u32(key.frame), new Uint8Array([1]), u32(key.states.length));
    for (const state of key.states) {
      parts.push(fixed(state.name, 20), new Uint8Array([state.enabled ? 1 : 0]));
    }
  }
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out.buffer;
}

describe('mmdBezier', () => {
  it('is the identity on the linear curve and pinned at the ends', () => {
    for (const x of [0, 0.25, 0.5, 0.9, 1])
      expect(mmdBezier(20 / 127, 20 / 127, 107 / 127, 107 / 127, x)).toBeCloseTo(x, 6);
    expect(mmdBezier(1, 0, 0, 1, 0)).toBe(0);
    expect(mmdBezier(1, 0, 0, 1, 1)).toBe(1);
  });

  it('solves x for the curve parameter: an ease-in-out is symmetric about the middle', () => {
    const ease = (x: number) => mmdBezier(0.6, 0, 0.4, 1, x);
    expect(ease(0.5)).toBeCloseTo(0.5, 6);
    expect(ease(0.2)).toBeLessThan(0.2);
    expect(ease(0.2) + ease(0.8)).toBeCloseTo(1, 6);
  });
});

describe('readVmd', async () => {
  const s = Math.SQRT1_2;
  const ease = [127, 0, 0, 127];
  const linear = [20, 20, 107, 107];
  const motion = await readVmd(
    writeVmd(
      [
        {
          bone: 'center',
          frame: 30,
          t: [0, 10, 0],
          r: [0, 0, 0, 1],
          curves: [ease, linear, linear, ease],
        },
        { bone: 'center', frame: 0, t: [0, 0, 0], r: [0, 0, 0, 1] },
        { bone: 'arm', frame: 10, t: [0, 0, 0], r: [0, 0, s, s] },
        { bone: 'arm', frame: 0, t: [0, 0, 0], r: [0, 0, 0, 1] },
        { bone: 'arm', frame: 10, t: [0, 0, 0], r: [0, 0, -s, s] },
      ],
      [
        { morph: 'a', frame: 0, weight: 0 },
        { morph: 'a', frame: 10, weight: 1 },
      ],
      [{ frame: 20, states: [{ name: 'legIK', enabled: false }] }],
    ),
  );

  it('groups keys per track in frame order, the last of a duplicated frame winning', () => {
    expect([...motion.bones.keys()]).toEqual(['center', 'arm']);
    expect([...motion.bones.get('center')!.frames]).toEqual([0, 30]);
    const arm = motion.bones.get('arm')!;
    expect([...arm.frames]).toEqual([0, 10]);
    expect(arm.rotations[6]).toBeCloseTo(-s, 6);
    expect(motion.frameCount).toBe(30);
  });

  it('reads every channel curve, including the two the flag bytes hide', () => {
    const curves = motion.bones.get('center')!.curves;
    expect([...curves.subarray(16, 20)]).toEqual([1, 0, 0, 1]);
    expect([...curves.subarray(28, 32)]).toEqual([1, 0, 0, 1]);
    expect(curves[24]).toBeCloseTo(20 / 127, 6);
  });

  it('eases each channel by its own curve', () => {
    const t = new Float32Array(3);
    const r = quat.create();
    sampleVmdBone(motion.bones.get('center')!, 6, t, r);
    expect(t[1]).toBeCloseTo(2, 5); // linear y
    sampleVmdBone(motion.bones.get('center')!, 40, t, r);
    expect(t[1]).toBe(10); // held past the last key
    sampleVmdBone(motion.bones.get('arm')!, 5, t, r);
    expect(r[2]).toBeCloseTo(-Math.sin(Math.PI / 8), 5); // halfway to -90° about z
  });

  it('interpolates morph weights linearly and holds IK states from their key', () => {
    expect(sampleVmdMorph(motion.morphs.get('a')!, 2.5)).toBeCloseTo(0.25, 6);
    const ik = motion.ik.get('legIK')!;
    expect(sampleVmdIk(ik, 10)).toBe(true);
    expect(sampleVmdIk(ik, 20)).toBe(false);
  });
});
