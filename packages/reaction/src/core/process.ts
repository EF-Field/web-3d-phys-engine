/**
 * An irreversible reaction inside one carrier: `reactant` turns into `products` at the
 * carrier's temperature, first order in the reactant's mass, at an Arrhenius rate (or, at the
 * carrier's surface, by the oxygen that gets to it and reacts there). Phase
 * changes and evaporation are not reactions: they follow from the enthalpy curve and the
 * vapour pressure.
 */
export interface ReactionDef {
  id: string;
  reactant: string;
  // kg per kg of reactant that stay in the carrier; the rest of the mass leaves as exhaust
  products: { substance: string; yield: number }[];
  // kg of oxygen taken from the medium per kg of reactant
  oxygen?: number;
  // The gas the mass that leaves is counted as (a substance id)
  exhaust?: string;
  // What caps the oxygen supply: the carrier's own surface (a solid burning at its surface),
  // or nothing (a gas flame entrains the air it needs)
  oxygenSupply?: 'surface' | 'entrained';
  // J released per kg of reactant with reactant and products at the same temperature;
  // negative when the reaction absorbs heat
  heat: number;
  // Share of `heat` that stays in the carrier; the rest goes to the surroundings
  retained: number;
  // rate constant = A·exp(-Ea / RT): A in 1/s, Ea in J/mol
  // A reaction at the carrier's surface (`oxygenSupply: 'surface'`) goes by the surface and not
  // by how much reactant lies under it: there the constant is the speed, in m/s, at which the
  // surface takes up the oxygen next to it, and A is in m/s
  kinetics: { A: number; Ea: number };
  // K at which the reaction runs in the part of a carrier that is alight. A burning solid is
  // not at one temperature: under a flame a thin layer sits at about this while the rest is
  // cooler, and the reaction goes there as fast as the heat arriving can bring reactant up to
  // it. Set on the reaction that turns a solid fuel into what burns
  front?: number;
  // States (ids) the carrier must / must not be in
  when?: { all?: string[]; none?: string[] };
}
