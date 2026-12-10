export const PHASES = ['solid', 'liquid', 'gas'] as const;
export type Phase = (typeof PHASES)[number];
export type PerPhase = Partial<Record<Phase, number>>;

export interface Transition {
  // K, at standard pressure
  temperature: number;
  // J/kg absorbed going to the higher phase
  latentHeat: number;
}

/**
 * A substance, in bulk: every number here is a statistical property of a great many particles,
 * grouped by the question it answers.
 */
export interface SubstanceDef {
  id: string;
  // Equilibrium: which phase at which temperature, and what a change costs
  thermo: {
    // J/(kg·K); the phases listed are the phases the substance takes
    heatCapacity: PerPhase;
    melt?: Transition;
    boil?: Transition;
    // kg/mol; required of a substance that boils (its vapour pressure follows from it)
    molarMass?: number;
  };
  // How fast things move through the bulk
  transport: {
    // W/(m·K), of the condensed phases
    conductivity: PerPhase;
  };
  // How the surface exchanges with what surrounds it
  surface: {
    emissivity: number;
    // m³ of liquid one kg of the solid soaks up
    absorbency?: number;
    // 1/s: how fast that capacity fills while liquid is supplied
    wettingRate?: number;
  };
  mechanics: {
    // kg/m³, of the condensed phases
    density: PerPhase;
  };
}

/** A substance with its enthalpy curve laid out: h(T) = base[i] + cp[i]·T inside phase i. */
export interface Substance {
  readonly index: number;
  readonly id: string;
  readonly def: SubstanceDef;
  readonly phases: readonly Phase[];
  readonly cp: readonly number[];
  readonly base: readonly number[];
  // transitions[i] separates phases[i] and phases[i + 1]
  readonly transitions: readonly Transition[];
  // Position in `phases` of the gas phase, -1 when the substance has none
  readonly gas: number;
  readonly liquid: number;
}

export function compileSubstance(def: SubstanceDef, index: number): Substance {
  const phases = PHASES.filter((phase) => def.thermo.heatCapacity[phase] !== undefined);
  if (phases.length === 0) throw new Error(`substance ${def.id}: no heat capacity`);
  const cp = phases.map((phase) => def.thermo.heatCapacity[phase]!);
  const transitions: Transition[] = [];
  const base = [0];
  for (let i = 1; i < phases.length; i++) {
    const transition = phases[i] === 'gas' ? def.thermo.boil : def.thermo.melt;
    if (phases[i - 1] === 'solid' && phases[i] === 'gas') {
      throw new Error(`substance ${def.id}: sublimation is not modelled, give it a liquid phase`);
    }
    if (!transition) {
      throw new Error(
        `substance ${def.id}: no transition between ${phases[i - 1]} and ${phases[i]}`,
      );
    }
    transitions.push(transition);
    // Continuity of h across the transition, plus the latent heat
    base.push(base[i - 1] + (cp[i - 1] - cp[i]) * transition.temperature + transition.latentHeat);
  }
  if (def.thermo.boil && def.thermo.molarMass === undefined) {
    throw new Error(`substance ${def.id}: a substance that boils needs a molar mass`);
  }
  return {
    index,
    id: def.id,
    def,
    phases,
    cp,
    base,
    transitions,
    gas: phases.indexOf('gas'),
    liquid: phases.indexOf('liquid'),
  };
}

/** J/kg of the substance in phase `phase` (a position in `substance.phases`) at `temperature`. */
export function phaseEnthalpy(substance: Substance, phase: number, temperature: number): number {
  return substance.base[phase] + substance.cp[phase] * temperature;
}

/** The phase (position in `substance.phases`) stable at `temperature`; the lower one at a transition. */
export function stablePhase(substance: Substance, temperature: number): number {
  let phase = 0;
  while (
    phase < substance.transitions.length &&
    temperature > substance.transitions[phase].temperature
  ) {
    phase++;
  }
  return phase;
}

/** J/kg of the substance in its stable phase at `temperature`. */
export function stableEnthalpy(substance: Substance, temperature: number): number {
  return phaseEnthalpy(substance, stablePhase(substance, temperature), temperature);
}
