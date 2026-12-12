import type { ElectricContent } from './conductors';

/** Electric properties of the standard substances, by their ids in `STANDARD_CONTENT`. */
export const STANDARD_ELECTRIC: ElectricContent = {
  conductivity: {
    // Rain and tap water: their dissolved salts, not the water, carry the current (pure water
    // is 5.5e-6). Ice keeps the ions out of its lattice
    water: { solid: 1e-7, liquid: 5e-3 },
    // Oven-dry wood; the water a wet stick holds is counted as water
    wood: { solid: 1e-14 },
    // Charcoal: from 1e-4 at a low charring temperature to 1e3 past 1000 °C
    char: { solid: 1 },
    ash: { solid: 1e-6 },
    iron: { solid: 1.0e7, liquid: 7e5 },
    // Rock and the soil over it: 1e-6 when dry, up to 1e-2 when damp
    stone: { solid: 1e-4 },
  },
  // Two clean dry surfaces pressed lightly: a few mΩ over a square centimetre
  contactConductance: 1e6,
  // Air at sea level across centimetre gaps; a long spark's average field is a few times lower
  breakdownField: 3e6,
  // A short arc carries kiloamperes from a few tens of volts: its channel is a good conductor
  arcConductance: 100,
  // Below about an ampere an arc in air cannot keep its channel hot
  arcCurrent: 1,
  // Most of an arc's energy goes into the channel: the air's heat, the light and the bang
  electrodeShare: 0.1,
};
