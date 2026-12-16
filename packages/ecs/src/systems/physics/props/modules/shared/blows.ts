import { Physics } from '@physics';
import type { vec3 } from 'gl-matrix';
import type { Vec3 } from '../../../../../types/types';
import type { PropSweep } from '../../facts/facts';
import type { FreeRole, Given, PropStep } from '../PropModule';

/** What a blade gives a prop it passes through, as it moves (PropModel.strike). */
export function struckMoving({ models, field }: PropStep, sweep: PropSweep): Given {
  return (out, offset, position, index) => {
    models.at(position).strike(out, offset, sweep, position, field.masses[index], field.unit);
    field.strike(index);
  };
}

/** What a blade gives a prop it passes through lying at rest with others. */
export function struckLying(step: PropStep, sweep: PropSweep, free: FreeRole): Given {
  const moving = struckMoving(step, sweep);
  return (out, offset, position, index) => {
    out.fill(0, offset, offset + 3);
    moving(out, offset, position, index);
    free.hit(index);
  };
}

/** Leaves a prop at rest as it is let go. */
export const letGo: Given = (out, offset) => {
  out.fill(0, offset, offset + 3);
};

/** Whether a prop at `position` is met by what acts on it. */
export type Met = (position: Vec3 | vec3) => boolean;

/** Whether the force fields free what rests at a place (PropModel.frees). */
export function freedAt({ facts, models }: PropStep, gravity: number): Met {
  const gained = new Float32Array(3);
  return (position) => {
    Physics.Field.sample(gained, 0, facts.field, position);
    return models.at(position).frees(gained, gravity);
  };
}
