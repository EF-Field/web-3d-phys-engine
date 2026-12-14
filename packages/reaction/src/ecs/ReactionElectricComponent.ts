import { Component } from '@ecs/core/ecs/Component';
import type { ElectricContent } from '../electric/conductors';
import type { ElectricGap } from '../electric/network';
import type { ReactiveBodyComponent } from './ReactiveBodyComponent';

/** J and C that crossed the electric world's boundary since it began, positive into it. */
export interface ElectricBooks {
  // Charge the sources and the earth gave, and the work they did giving it
  sourceCharge: number;
  sourceWork: number;
  // Heat into the bodies, the ground surface's cells, the sources' own resistance, the earth
  // below, the air
  bodies: number;
  cells: number;
  sources: number;
  earth: number;
  air: number;
}

/** An arc burning in the last update: between two bodies, or from a body to the earth. */
export interface ElectricArc {
  a: ReactiveBodyComponent;
  b: ReactiveBodyComponent | undefined;
  // A
  current: number;
}

/**
 * Charge in the reaction world, beside its medium: how matter conducts and breaks down, the
 * earth the bodies stand on, and what the system found in its last update. A body's charge and
 * potential live on the body; the arcs' state lives here, between updates.
 */
export class ReactionElectricComponent extends Component {
  static componentName = 'ReactionElectric';
  // One of a scene and holding its whole state: a removed one is not kept for another scene
  static poolConfig = { initialSize: 0, maxSize: 0 };

  content: ElectricContent;
  // m, the height of the earth's surface; a body whose underside is within `reach` of it stands
  // on it
  ground = 0;
  reach = 0.005;
  // S/m of the earth; its spreading resistance under a footprint of radius r is 1/(4σr)
  earthConductivity: number;
  // Of the ground under the surface's layer, against which a cell holds its charge: moist soil
  // 10–30, dry 3–5
  groundPermittivity = 10;
  // C and V of each cell of the ground surface's layer, when there is one
  cellCharge = new Float64Array(0);
  cellPotential = new Float64Array(0);
  books: ElectricBooks = {
    sourceCharge: 0,
    sourceWork: 0,
    bodies: 0,
    cells: 0,
    sources: 0,
    earth: 0,
    air: 0,
  };
  arcs: ElectricArc[] = [];
  // Gaps by the pair of bodies they lie between; the earth is `undefined`
  gaps = new Map<ReactiveBodyComponent, Map<ReactiveBodyComponent | undefined, ElectricGap>>();

  constructor(props: { content: ElectricContent; earthConductivity: number }) {
    super(ReactionElectricComponent.componentName);
    this.content = props.content;
    this.earthConductivity = props.earthConductivity;
  }
}
