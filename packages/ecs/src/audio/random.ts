/**
 * The chance sounds are picked by: which line is said, who talks when nobody is asked, which
 * variation of a sound plays. Sound is real time and a driven run is silent, so these draws must
 * not come from the replay's random numbers (World.replay.random): a run taken again would draw
 * differently from the one recorded wherever a sound had drawn in between.
 */
export function soundRandom(): number {
  return Math.random();
}
