import { quat, vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { GRAVITY } from '../../constants';
import { AIR_DENSITY } from '../air';
import { dragForce, dragImpulse, dragKept, dragRate, flyThroughAir, terminalSpeed } from '../drag';
import { liftSpeed, plateArea, plateDragArea, plateForce, restingLift } from '../plate';
import { wallDragRate } from '../wall';

// A leaf: 6 by 4 cm, a third of a gram
const HALF_WIDTH = 0.03;
const HALF_LENGTH = 0.02;
const MASS = 3e-4;
const RATE = dragRate(AIR_DENSITY, plateDragArea(HALF_WIDTH, HALF_LENGTH), MASS);

describe('the drag law', () => {
  it('is ½·ρ·C_d·A·|u|·u along the flow', () => {
    const force = dragForce(vec3.create(), 1.2, 0.5, [3, 0, 4]);
    expect(vec3.length(force)).toBeCloseTo(0.5 * 1.2 * 0.5 * 25, 9);
    expect(force[0] / force[2]).toBeCloseTo(3 / 4, 9);
  });

  it('gives an impulse that brings a body at most to the flow, however long the step', () => {
    for (const dt of [1e-3, 1, 1e3]) {
      const impulse = dragImpulse(vec3.create(), 2, [10, 0, 0], [4, 0, 0], 0.3, dt);
      const after = 10 + impulse[0] / 2;
      expect(after).toBeLessThanOrEqual(10);
      expect(after).toBeGreaterThanOrEqual(4);
    }
    expect(dragKept(0.3, 6, 0)).toBe(1);
  });
});

describe('flyThroughAir', () => {
  it('falls through still air at the speed its drag holds against its weight', () => {
    const position = vec3.create();
    const velocity = vec3.create();
    for (let i = 0; i < 300; i++)
      flyThroughAir(position, velocity, [0, 0, 0], RATE, GRAVITY, 1 / 60);
    expect(-velocity[1]).toBeCloseTo(terminalSpeed(RATE, GRAVITY), 2);
  });

  it('is carried at the speed of the air it flies in, whatever the step', () => {
    for (const dt of [1 / 240, 1 / 15]) {
      const position = vec3.create();
      const velocity = vec3.fromValues(-10, 0, 0);
      for (let t = 0; t < 2; t += dt)
        flyThroughAir(position, velocity, [4, 0, 0], RATE, GRAVITY, dt);
      expect(velocity[0]).toBeCloseTo(4, 2);
    }
  });
});

describe('a plate', () => {
  const scratch = { normal: vec3.create(), along: vec3.create(), axis: vec3.create() };

  it('takes its broadside drag from a flow straight at its face', () => {
    const force = vec3.create();
    const offset = vec3.create();
    plateForce(force, offset, quat.create(), HALF_WIDTH, HALF_LENGTH, [0, 1, 0], 1.2, scratch);
    expect(force[1]).toBeCloseTo(0.5 * 1.2 * plateDragArea(HALF_WIDTH, HALF_LENGTH), 9);
    expect(vec3.length(offset)).toBe(0);
  });

  it('takes the force of a flow along it a quarter chord upstream of its center', () => {
    const force = vec3.create();
    const offset = vec3.create();
    plateForce(force, offset, quat.create(), HALF_WIDTH, HALF_LENGTH, [2, 0, 0], 1.2, scratch);
    expect(force[0]).toBeGreaterThan(0);
    expect(offset[0]).toBeCloseTo(-0.25 * 2 * HALF_WIDTH, 7);
  });

  it('is lifted off the ground by the least speed at which the air holds its weight', () => {
    const area = plateArea(HALF_WIDTH, HALF_LENGTH);
    const speed = liftSpeed(MASS, area, AIR_DENSITY, GRAVITY);
    expect(restingLift(area, [0, speed, 0], AIR_DENSITY)).toBeCloseTo(MASS * GRAVITY, 12);
  });
});

describe('a wall', () => {
  it('slows the layer over it as the shear ½·C_f·ρ·|u|·u spread over the layer', () => {
    const rate = wallDragRate(0.01, 0.5);
    // Over a short step the layer loses (½·C_f·|u|·u / h)·dt of its speed
    const kept = dragKept(rate, 4, 1e-4);
    expect((1 - kept) * 4).toBeCloseTo((0.5 * 0.01 * 16 * 1e-4) / 0.5, 9);
  });
});
