import { vec3 } from 'gl-matrix';
import type { AirSource } from '../../../propAir';
import type { Met } from './blows';
import type { Given, PropStep } from '../PropModule';

// What moves the air also takes up room: props at rest inside a wake's sphere (a foot, the body
// about the hips) that it moves are knocked out of what they lie in, as the level where each lies
// answers it

/** Whether `wake` moves what rests at a place (PropModel.pushes). */
export function shoves({ models }: PropStep, wake: AirSource): Met {
  return (position) =>
    vec3.distance(position, wake.center) < wake.radius &&
    models.at(position).pushes(wake, position);
}

/** What `wake` gives a prop it knocks out (PropModel.shove). */
export function shovedBy({ models, field }: PropStep, wake: AirSource): Given {
  return (out, offset, position, index) => {
    out.fill(0, offset, offset + 3);
    models.at(position).shove(out, offset, wake, position, field.unit);
    field.strike(index);
  };
}
