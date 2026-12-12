import type { ReactionDef } from './process';
import type { StateDef } from './state';
import { compileSubstance, type Substance, type SubstanceDef } from './substance';

/** What a reaction world is made of: the tables the engine runs, and nothing else. */
export interface PlumeOptics {
  // m² of light blocked per kg: of the gas as it leaves, or, for a vapour that `condenses`,
  // of the droplets it forms where it meets cooler air
  extinction: number;
  // Share of the blocked light that is scattered, not absorbed: 1 is white, 0 is black
  albedo: number;
  condenses?: boolean;
}

export interface ReactionContent {
  substances: SubstanceDef[];
  reactions: ReactionDef[];
  states: StateDef[];
  // m: the liquid film any surface holds
  filmThickness: number;
  // 1/s: how fast that film forms while liquid is supplied
  filmWettingRate: number;
  // W/(m²·K) between a surface and liquid running over it
  streamFilm: number;
  // s a gas stays with the carrier that released it before it is gone into the medium
  ventTime: number;
  // kg below which a body is no body: what is left of it disperses. A body's laws are those
  // of matter in bulk, and stop meaning anything long before the last molecule
  traceMass: number;
  flame: {
    // Air a flame draws in, as a multiple of what its burning needs
    excessAir: number;
    // 1/m: how strongly the flame's soot absorbs and emits. A flame radiates as a grey gas of
    // emissivity 1 - exp(-absorption · thickness): a candle is nearly transparent, a bonfire
    // nearly black
    absorption: number;
    // W/(m²·K) between the flame's gases and a surface they wash over
    convection: number;
    // Share of a burning body's own surface its flame washes over
    feedback: number;
  };
  contact: {
    // m: bodies no further apart than this touch
    reach: number;
    // m between two surfaces that lie against each other, unless a body says otherwise
    gap: number;
    // W/(m·K) of the air that fills a dry joint
    air: number;
  };
  plume: {
    // Growth of a plume's radius per meter of rise, as it draws in the air around it
    entrainment: number;
    // m/s a plume rises at with nothing to lift it: the stir of still air
    stillRise: number;
    // What a gas does to light once it is in the air, by substance. A gas with no entry is
    // invisible
    optics: Record<string, PlumeOptics>;
  };
  // A body in all of the first states and none of the second falls apart: what is left of it
  // scatters. Spent fuel that has stopped glowing, here
  scatter?: { all?: string[]; none?: string[] };
  // The substance reactions draw on as oxygen
  oxygen: string;
}

export interface PhaseTransition {
  substance: number;
  temperature: number;
  latentHeat: number;
}

export interface Reaction {
  readonly index: number;
  readonly def: ReactionDef;
  readonly reactant: number;
  readonly products: readonly { substance: number; yield: number }[];
  readonly oxygen: number;
  // kg leaving the carrier per kg of reactant, and the substance it leaves as (-1: untracked)
  readonly exhaust: number;
  readonly exhaustSubstance: number;
  // State masks: all of `all` set, none of `none`
  readonly all: number;
  readonly none: number;
}

export type StateObservable =
  | { kind: 'temperature' }
  | { kind: 'saturation' }
  // By substance index, with the index of the wanted phase in each (-1: all phases)
  | { kind: 'massFraction'; substances: number[]; phases: number[] }
  | { kind: 'reactionPower'; reaction: number }
  | { kind: 'flamePower' }
  | { kind: 'potential' };

export interface State {
  readonly def: StateDef;
  readonly bit: number;
  readonly observable: StateObservable;
}

export interface Rules {
  readonly content: ReactionContent;
  readonly substances: readonly Substance[];
  // Every phase transition of every substance, coldest first
  readonly transitions: readonly PhaseTransition[];
  readonly reactions: readonly Reaction[];
  readonly states: readonly State[];
  // State masks of `scatter`; `scatterAll` is 0 when nothing scatters
  readonly scatterAll: number;
  readonly scatterNone: number;
  readonly oxygen: Substance;
  substance(id: string): Substance;
  state(id: string): State;
}

export function compileRules(content: ReactionContent): Rules {
  const substances = content.substances.map(compileSubstance);
  const substanceIndex = new Map(substances.map((substance) => [substance.id, substance.index]));
  const substanceOf = (id: string, where: string): number => {
    const index = substanceIndex.get(id);
    if (index === undefined) throw new Error(`${where}: unknown substance ${id}`);
    return index;
  };
  for (const substance of substances) {
    for (const phase of substance.phases) {
      if (phase !== 'gas' && substance.def.mechanics.density[phase] === undefined) {
        throw new Error(`substance ${substance.id}: no density for its ${phase} phase`);
      }
    }
  }

  const transitions = substances
    .flatMap((substance) =>
      substance.transitions.map((transition) => ({ substance: substance.index, ...transition })),
    )
    .sort((a, b) => a.temperature - b.temperature);

  if (content.states.length > 31) throw new Error('at most 31 states fit the state mask');
  const stateBit = new Map(content.states.map((state, i) => [state.id, 1 << i]));
  const maskOf = (ids: string[] | undefined, where: string): number =>
    (ids ?? []).reduce((mask, id) => {
      const bit = stateBit.get(id);
      if (bit === undefined) throw new Error(`${where}: unknown state ${id}`);
      return mask | bit;
    }, 0);

  const reactions = content.reactions.map((def, index): Reaction => {
    const where = `reaction ${def.id}`;
    const products = def.products.map((product) => ({
      substance: substanceOf(product.substance, where),
      yield: product.yield,
    }));
    const oxygen = def.oxygen ?? 0;
    const exhaust = 1 + oxygen - products.reduce((sum, product) => sum + product.yield, 0);
    if (exhaust < -1e-12) throw new Error(`${where}: products outweigh the reactants`);
    return {
      index,
      def,
      reactant: substanceOf(def.reactant, where),
      products,
      oxygen,
      exhaust: Math.max(0, exhaust),
      exhaustSubstance: def.exhaust === undefined ? -1 : substanceOf(def.exhaust, where),
      all: maskOf(def.when?.all, where),
      none: maskOf(def.when?.none, where),
    };
  });
  const reactionIndex = new Map(reactions.map((reaction) => [reaction.def.id, reaction.index]));

  const states = content.states.map((def, i): State => {
    const where = `state ${def.id}`;
    const source = def.observable;
    let observable: StateObservable;
    if (source.kind === 'massFraction') {
      const ids = typeof source.substance === 'string' ? [source.substance] : source.substance;
      const members = ids.map((id) => substances[substanceOf(id, where)]);
      const phases = members.map((substance) => {
        if (source.phase === undefined) return -1;
        const phase = substance.phases.indexOf(source.phase);
        if (phase < 0) throw new Error(`${where}: ${substance.id} has no ${source.phase} phase`);
        return phase;
      });
      observable = {
        kind: 'massFraction',
        substances: members.map((substance) => substance.index),
        phases,
      };
    } else if (source.kind === 'reactionPower') {
      const reaction = reactionIndex.get(source.reaction);
      if (reaction === undefined) throw new Error(`${where}: unknown reaction ${source.reaction}`);
      observable = { kind: 'reactionPower', reaction };
    } else {
      observable = source;
    }
    return { def, bit: 1 << i, observable };
  });
  const stateIndex = new Map(states.map((state, i) => [state.def.id, i]));

  return {
    content,
    substances,
    transitions,
    reactions,
    states,
    scatterAll: maskOf(content.scatter?.all, 'scatter'),
    scatterNone: maskOf(content.scatter?.none, 'scatter'),
    oxygen: substances[substanceOf(content.oxygen, 'rules')],
    substance: (id) => substances[substanceOf(id, 'rules')],
    state: (id) => {
      const index = stateIndex.get(id);
      if (index === undefined) throw new Error(`rules: unknown state ${id}`);
      return states[index];
    },
  };
}
