import { type Flame, flameBase, flameEmissivity, flameReach } from './flame';
import type { Box, Placed } from './geometry';
import type { Rules } from './rules';

// m: the flames of the bodies within one cell of the ground this wide stand as one fire
const FIRE_CELL = 0.25;
const CELL_OFFSET = 32768;

/**
 * The flames of the bodies burning close together, as the one fire they stand in: flames whose
 * feet meet draw their air and rise as one column, as high as a fire of their power together
 * over the ground they cover together. What stands near is washed and lit by that column, not
 * by each of its flames.
 */
export interface Fire {
  // The burning bodies it is of, as indices into the placed bodies
  members: number[];
  flame: Flame;
  // What it stands on: the room its bodies take together
  box: Box;
}

/**
 * The fires the burning bodies stand in, one for the flames of each cell of the ground. A
 * flame alone in its cell is its own fire, as it is.
 */
export function findFires(rules: Rules, placed: readonly Placed[]): Fire[] {
  const cells = new Map<number, number[]>();
  placed.forEach(({ body, box }, index) => {
    if (!(body.flame.power > 0)) return;
    const key =
      (Math.floor(box.center[0] / FIRE_CELL) + CELL_OFFSET) * 65536 +
      (Math.floor(box.center[2] / FIRE_CELL) + CELL_OFFSET);
    const members = cells.get(key);
    if (members) members.push(index);
    else cells.set(key, [index]);
  });
  const fires: Fire[] = [];
  for (const members of cells.values()) {
    if (members.length === 1) {
      const { body, box } = placed[members[0]];
      fires.push({ members, flame: body.flame, box });
      continue;
    }
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    let power = 0;
    let radiated = 0;
    let heat = 0;
    let base = 0;
    for (const index of members) {
      const { body, box } = placed[index];
      const { flame } = body;
      power += flame.power;
      radiated += flame.radiated;
      heat += flame.temperature * flame.power;
      base += flameBase(body);
      for (let k = 0; k < 3; k++) {
        low[k] = Math.min(low[k], box.center[k] - box.size[k] / 2);
        high[k] = Math.max(high[k], box.center[k] + box.size[k] / 2);
      }
    }
    const box: Box = {
      center: [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2, (low[2] + high[2]) / 2],
      size: [high[0] - low[0], high[1] - low[1], high[2] - low[2]],
    };
    // Bodies lying over one another burn on the ground they cover, not on all their surfaces
    const { diameter, height } = flameReach(Math.min(base, box.size[0] * box.size[2]), power);
    fires.push({
      members,
      flame: {
        power,
        diameter,
        height,
        temperature: heat / power,
        emissivity: flameEmissivity(rules, diameter),
        radiated,
      },
      box,
    });
  }
  return fires;
}
