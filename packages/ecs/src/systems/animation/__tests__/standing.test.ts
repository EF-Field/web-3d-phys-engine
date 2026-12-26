import type { RigNode } from '@animation/rig';
import { quat, vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { bindStance, standPose } from '../standing';

// A shin along x with a foot that points 36 degrees off it at rest, bending about z
const node = (name: string, children: number[], translation: vec3): RigNode =>
  ({ name, children, translation, rotation: [0, 0, 0, 1], scale: [1, 1, 1] }) as RigNode;
const REST = 36;
const rad = (degrees: number) => (degrees * Math.PI) / 180;
const nodes = [
  node('hips', [1], [0, 1, 0]),
  node('calf', [2], [0, 0, 0]),
  node('foot', [3], [0.4, 0, 0]),
  node('toes', [], [0.14 * Math.cos(rad(REST)), 0.14 * Math.sin(rad(REST)), 0]),
];
const about = (degrees: number) => [...quat.setAxisAngle(quat.create(), [0, 0, 1], rad(degrees))];
const FOOT = [{ foot: 2, ball: 3 }];

// How far off the shin the foot points once a clip that has it at `degrees` stands in the stance
function pointed(degrees: number, turned: number, anklesShow: boolean): number {
  const turns = { foot: about(turned) as [number, number, number, number] };
  const standing = bindStance(nodes, [], { root: 'hips', drop: 0, turns }, FOOT);
  const pose = {
    translations: Float32Array.from(nodes.flatMap(({ translation }) => [...translation])),
    rotations: Float32Array.from(nodes.flatMap(({ rotation }) => [...rotation])),
    scales: Float32Array.from(nodes.flatMap(({ scale }) => [...scale])),
  };
  pose.rotations.set(about(degrees - REST), 2 * 4);
  standPose(pose, standing, anklesShow);
  const rotation = pose.rotations.subarray(2 * 4, 3 * 4) as unknown as quat;
  const toes = vec3.transformQuat(vec3.create(), nodes[3].translation as vec3, rotation);
  return (Math.atan2(toes[1], toes[0]) * 180) / Math.PI;
}

describe('a foot in a stance', () => {
  it('is turned as the stance has it while the ankle can', () => {
    expect(pointed(50, -10, true)).toBeCloseTo(40, 3);
  });

  it('points no farther than along the shin, and the farther the clip has it the farther', () => {
    const angles = [30, 0, -30, -45].map((degrees) => pointed(degrees, -10, true));
    expect(Math.min(...angles)).toBeGreaterThan(0);
    expect(angles).toEqual([...angles].sort((a, b) => b - a));
  });

  it('is left to the clip in the shoes it was made for', () => {
    expect(pointed(-30, 0, false)).toBeCloseTo(-30, 3);
  });
});
