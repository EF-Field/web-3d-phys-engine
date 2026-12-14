import type { ReactionContent } from '../core/rules';

/**
 * The first table: water, wood and what wood turns into, iron. Properties are handbook values
 * in SI units; the reaction kinetics are single-step fits of the order found in the fire
 * literature, chosen so a thin dry leaf lights a little under 400 °C.
 */
export const STANDARD_CONTENT: ReactionContent = {
  filmThickness: 1e-4,
  filmWettingRate: 5,
  // A falling film or a jet on a wall: 1e3 to 1e4
  streamFilm: 2000,
  ventTime: 0.2,
  traceMass: 1e-9,
  flame: { excessAir: 1.5, absorption: 0.8, convection: 40, feedback: 0.7 },
  contact: { reach: 1e-3, gap: 5e-5, air: 0.026 },
  plume: {
    entrainment: 0.12,
    stillRise: 0.15,
    optics: {
      // Fog droplets of about 5 µm radius: 3 / (2 ρ r)
      water: { extinction: 300, albedo: 1, condenses: true },
      // Unburnt pyrolysis gas condenses into tar droplets: thick, pale smoke
      volatiles: { extinction: 600, albedo: 0.85 },
      // Burnt gas is clear but for its soot: about 1.5 % of the fuel, at 8700 m²/kg
      smoke: { extinction: 55, albedo: 0.2 },
    },
  },
  oxygen: 'oxygen',
  substances: [
    {
      id: 'water',
      thermo: {
        heatCapacity: { solid: 2100, liquid: 4186, gas: 2010 },
        melt: { temperature: 273.15, latentHeat: 3.34e5 },
        boil: { temperature: 373.15, latentHeat: 2.257e6 },
        molarMass: 0.018015,
      },
      transport: { conductivity: { solid: 2.2, liquid: 0.6 } },
      surface: { emissivity: 0.96 },
      mechanics: { density: { solid: 917, liquid: 1000 } },
    },
    {
      id: 'wood',
      thermo: { heatCapacity: { solid: 1700 } },
      transport: { conductivity: { solid: 0.15 } },
      surface: { emissivity: 0.9, absorbency: 3e-4, wettingRate: 0.2 },
      mechanics: { density: { solid: 600 } },
    },
    {
      id: 'char',
      thermo: { heatCapacity: { solid: 1000 } },
      transport: { conductivity: { solid: 0.1 } },
      surface: { emissivity: 0.95, absorbency: 2e-4, wettingRate: 0.5 },
      mechanics: { density: { solid: 250 } },
    },
    {
      id: 'ash',
      thermo: { heatCapacity: { solid: 800 } },
      transport: { conductivity: { solid: 0.1 } },
      surface: { emissivity: 0.9 },
      mechanics: { density: { solid: 500 } },
    },
    {
      // The combustible gases wood breaks down into when heated
      id: 'volatiles',
      thermo: { heatCapacity: { gas: 1500 }, molarMass: 0.03 },
      transport: { conductivity: {} },
      surface: { emissivity: 0 },
      mechanics: { density: {} },
    },
    {
      id: 'oxygen',
      thermo: { heatCapacity: { gas: 918 }, molarMass: 0.031998 },
      transport: { conductivity: {} },
      surface: { emissivity: 0 },
      mechanics: { density: {} },
    },
    {
      id: 'nitrogen',
      thermo: { heatCapacity: { gas: 1040 }, molarMass: 0.028014 },
      transport: { conductivity: {} },
      surface: { emissivity: 0 },
      mechanics: { density: {} },
    },
    {
      // What burning leaves in the air: carbon dioxide and steam, taken as one gas
      id: 'smoke',
      thermo: { heatCapacity: { gas: 1100 }, molarMass: 0.035 },
      transport: { conductivity: {} },
      surface: { emissivity: 0 },
      mechanics: { density: {} },
    },
    {
      id: 'iron',
      thermo: {
        heatCapacity: { solid: 450, liquid: 820 },
        melt: { temperature: 1811, latentHeat: 2.47e5 },
      },
      transport: { conductivity: { solid: 80, liquid: 40 } },
      surface: { emissivity: 0.6 },
      mechanics: { density: { solid: 7870, liquid: 6980 } },
    },
    // The ground: granite, handbook values
    {
      id: 'stone',
      thermo: { heatCapacity: { solid: 790 } },
      transport: { conductivity: { solid: 2.8 } },
      surface: { emissivity: 0.9 },
      mechanics: { density: { solid: 2700 } },
    },
  ],
  reactions: [
    {
      id: 'pyrolysis',
      reactant: 'wood',
      products: [
        { substance: 'char', yield: 0.2 },
        { substance: 'volatiles', yield: 0.8 },
      ],
      // With the heat that brings wood to where it breaks down this is its heat of
      // gasification, 1.8 MJ/kg (Tewarson & Pion 1976, Douglas fir): what a flame has to give
      // its fuel for each kg it burns, and so how fast it burns
      heat: -1.2e6,
      retained: 1,
      kinetics: { A: 2e9, Ea: 1.25e5 },
      // Wood under a flame chars at its surface at about 380 °C
      front: 650,
    },
    {
      id: 'flame',
      reactant: 'volatiles',
      products: [],
      oxygen: 1.3,
      oxygenSupply: 'entrained',
      exhaust: 'smoke',
      heat: 1.4e7,
      // A flame stands off the surface: most of its heat rises away with the hot gas
      // The flame burns in the gas: what the fuel gets of it comes back through its surface
      retained: 0,
      kinetics: { A: 1e10, Ea: 1.2e5 },
    },
    {
      id: 'charOxidation',
      reactant: 'char',
      products: [{ substance: 'ash', yield: 0.05 }],
      oxygen: 2.5,
      oxygenSupply: 'surface',
      exhaust: 'smoke',
      heat: 3e7,
      retained: 0.6,
      // m/s: the surface takes oxygen as fast as still air brings it at about 430 °C. Below
      // that char sits in air unchanged, above it an ember burns as fast as air reaches it
      kinetics: { A: 4e6, Ea: 1.2e5 },
    },
  ],
  states: [
    { id: 'wet', observable: { kind: 'saturation' }, enter: 0.3, exit: 0.1 },
    {
      id: 'frozen',
      observable: { kind: 'massFraction', substance: 'water', phase: 'solid' },
      enter: 0.02,
      exit: 0.005,
    },
    {
      id: 'burning',
      observable: { kind: 'flamePower' },
      enter: 2e3,
      exit: 5e2,
    },
    {
      id: 'smoldering',
      observable: { kind: 'reactionPower', reaction: 'charOxidation' },
      // A glowing ember gives off 100 kW per kg and more. Ash with a trace of char in it, kept
      // hot by something else, oxidises at a few kW per kg: that is not glowing
      enter: 2e4,
      exit: 1e4,
    },
    {
      id: 'charred',
      observable: { kind: 'massFraction', substance: 'char' },
      enter: 0.3,
      exit: 0.2,
    },
    {
      // Nothing left that burns with a flame. Char and ash do not turn back into wood, so
      // once in, a body stays in
      id: 'burnt',
      observable: { kind: 'massFraction', substance: ['char', 'ash'] },
      enter: 0.98,
      exit: 0.9,
    },
    {
      // Char holds together; what it burns down to does not
      id: 'ashen',
      observable: { kind: 'massFraction', substance: 'ash' },
      enter: 0.9,
      exit: 0.8,
    },
    // A kilovolt is what the hand feels; far below what jumps a gap
    { id: 'charged', observable: { kind: 'potential' }, enter: 1e3, exit: 1e2 },
  ],
  // Ash has no strength: once it stops glowing it falls to dust. Char stays as it is
  scatter: { all: ['ashen'], none: ['burning', 'smoldering'] },
};
