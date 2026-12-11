import { MotionImpulsesComponent } from '@ecs/components/combat/MotionImpulsesComponent';
import { AirFlowComponent } from '@ecs/components/physics/AirFlowComponent';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { System } from '@ecs/core/ecs/System';
import { airOverlap, depositIntoAir, drainFallen, giveToAir, sampleAir } from '../air/coupling';
import type { Air } from '../air/air';
import { drawFromAir, type AirDraw, type AirDrawn } from '../air/draws';
import type { AirTie } from '../air/ties';
import { pushAir } from '../air/momentum';
import { advanceAir } from '../air/step';
import { drainLiquid } from '../core/body';
import {
  conductThrough,
  contactLink,
  exposeToFlame,
  radiantLink,
  wickAmong,
  type HeatLink,
  type Touching,
} from '../core/contact';
import { layerBody, layerLinks } from '../core/layers';
import {
  type Box,
  bodyBox,
  findCatches,
  findContacts,
  findSights,
  findExposures,
  flameBox,
  type Placed,
} from '../core/geometry';
import {
  drainCondensate,
  exchangeWithGas,
  exchangeWithWalls,
  sampleGas,
  settleGas,
} from '../core/gas';
import { flameReach } from '../core/flame';
import { gapAccess, type Medium } from '../core/medium';
import {
  airCoupling,
  burnYield,
  stepBody,
  stepInside,
  surfaceCoupling,
  takeConvected,
} from '../core/step';
import type { Rules } from '../core/rules';
import { footprint, restOn, settleWithAir, shedOnto, standIn } from '../surface/coupling';
import { stepSurface } from '../surface/step';
import { settleSurface } from '../surface/surface';
import { airFlowOf, pushesOf } from './worldFlow';
import { ReactionMediumComponent } from './ReactionMediumComponent';
import { ReactionSurfaceComponent } from './ReactionSurfaceComponent';
import { ReactiveBodyComponent } from './ReactiveBodyComponent';

// The longest stretch of simulated time one update hands a body; a higher time scale takes
// several of them
const MAX_STEP = 0.25;
const MAX_STEPS = 64;
// m: how deep into the air over it the ground's layer reaches
const GROUND_AIR = 1e-3;
// Factor the exchange at a body's surface changes by before its layers are cut anew
const RECUT = 1.5;

function touchingOf(contact: {
  share: number;
  conductance: number;
  a: ReactiveBodyComponent;
  b: ReactiveBodyComponent;
}): Touching {
  return {
    share: contact.share,
    conductance: contact.conductance,
    a: contact.a.body,
    b: contact.b.body,
  };
}

// A medium of the scene's kind to sample a place of the air into; what lies beyond the air
// (the surroundings it radiates to) stays the scene's
function placedMedium(scene: Medium, into: Medium | undefined): Medium {
  const medium = into ?? { ...scene, vapor: new Float64Array(scene.vapor.length) };
  medium.surroundings = scene.surroundings;
  return medium;
}

// A box with no volume (a flat layer) widened to the cell it lies in, as `sampleAir` takes it
function thickened(box: Box): Box {
  return { center: box.center, size: box.size.map((size) => Math.max(size, 1e-6)) as Box['size'] };
}

/**
 * What a body asks of the air after its step, as a draw on the cells `box` overlaps: the gas
 * it took in (its account is cleared of it: the J the intake was reckoned to bring is charged
 * to the heat the body gives the air, and what the air says the gas held when it left its
 * cells is given back), and the oxygen for what it asked to burn, to be used where it is
 * taken. Each draw is entered in `reactive.awaiting`; undefined where there is nothing to ask
 * or the box lies beyond the grid, and what was asked to burn there is granted.
 */
function drawOf(
  rules: Rules,
  air: Air,
  box: Box,
  reactive: ReactiveBodyComponent,
  dt: number,
): AirDraw | undefined {
  const { exchange } = reactive.body;
  const burning = reactive.burning!;
  const burns = burning.asked.splice(0);
  // With nothing burning, what the flame gave its fuel was the air's
  if (burns.length === 0) {
    exchange.heat -= burning.fed;
    burning.fed = 0;
  }
  const takes = air.gases.some((s) => exchange.intake[s] > 0);
  if (!takes && burns.length === 0) return undefined;
  let overlap = airOverlap(air, box);
  const total = overlap.inside + overlap.outside;
  const inside = total > 0 ? overlap.inside / total : 1;
  // A body with no volume of its own lies within one cell
  if (overlap.cells.length === 0) {
    overlap = airOverlap(air, { center: box.center, size: [1e-6, 1e-6, 1e-6] });
  }
  if (overlap.cells.length === 0 || !(overlap.inside > 0)) {
    burning.granted.push(...burns);
    burning.answered += dt;
    return undefined;
  }
  const { cells } = overlap;
  // From each cell in proportion to what it holds, as far as the copy here knows
  const split = (s: number, wanted: number): number[] => {
    const left = cells.map((c) => Math.max(0, air.masses[s * air.cells + c]));
    const held = left.reduce((sum, mass) => sum + mass, 0);
    return cells.map((_, k) =>
      held > 0 ? (wanted * left[k]) / held : (wanted * overlap.volumes[k]) / overlap.inside,
    );
  };
  const masses = new Map<number, number[]>();
  for (const s of air.gases) {
    const wanted = exchange.intake[s] * inside;
    if (wanted > 0) masses.set(s, split(s, wanted));
  }
  exchange.heat -= exchange.intakeEnthalpy;
  exchange.intake.fill(0);
  exchange.intakeEnthalpy = 0;
  let use: AirDraw['use'];
  let fed = 0;
  if (burns.length > 0) {
    const oxygen = rules.oxygen.index;
    const yields = burns.map((burn) => burnYield(rules, burn));
    const asked = yields.reduce((sum, each) => sum + each.oxygen, 0) * inside;
    const parts = split(oxygen, asked);
    const shares = parts.map((part) => (asked > 0 ? (part / asked) * inside : 0));
    const gases = new Map<number, { mass: number[]; enthalpy: number[] }>();
    // What the flame gave its fuel came out of the flame, not out of the air around it: it is
    // taken off what the burning gives the cells
    const given = yields.reduce((sum, each) => sum + each.heat, 0) * inside;
    fed = Math.min(given, burning.fed);
    burning.fed -= fed;
    const heat = shares.map((share) => (inside > 0 ? (-fed * share) / inside : 0));
    for (const made of yields) {
      shares.forEach((share, k) => (heat[k] += made.heat * share));
      if (made.gas < 0) continue;
      let gas = gases.get(made.gas);
      if (!gas)
        gases.set(made.gas, (gas = { mass: cells.map(() => 0), enthalpy: cells.map(() => 0) }));
      shares.forEach((share, k) => {
        gas.mass[k] += made.mass * share;
        gas.enthalpy[k] += made.enthalpy * share;
      });
    }
    masses.set(
      oxygen,
      parts.map((part, k) => part + (masses.get(oxygen)?.[k] ?? 0)),
    );
    use = { substance: oxygen, heat, gases };
  }
  reactive.awaiting.push({ burns, outside: 1 - inside, fed, span: dt });
  return { cells, masses, use };
}

/**
 * The air's answer to a body's draws: what its askings were served of the oxygen they wanted
 * is granted to burn in its next step, and the rest is free again. What it carried off comes
 * with the J it held in the cells it left.
 */
function receiveDrawn(rules: Rules, reactive: ReactiveBodyComponent, drawn: AirDrawn): void {
  reactive.body.exchange.heat += drawn.enthalpy;
  const burning = reactive.burning;
  if (!burning) return;
  const oxygen = rules.oxygen.index;
  const asked = drawn.asked.get(oxygen) ?? 0;
  const served = asked > 0 ? Math.min(1, (drawn.masses.get(oxygen) ?? 0) / asked) : 1;
  for (const { burns, outside, fed, span } of reactive.awaiting.splice(0, drawn.draws)) {
    burning.answered += span;
    // As far as the burning did not happen, what the flame gave its fuel is owed the air again
    reactive.body.exchange.heat -= fed * (1 - served);
    for (const burn of burns) {
      const mass = burn.mass * (outside + (1 - outside) * served);
      burning.reserved[rules.reactions[burn.reaction].reactant] -= burn.mass - mass;
      burning.granted.push({ ...burn, mass });
    }
  }
}

/** Steps every reactive body through the scene's medium, at the medium's time scale. */
export class ReactionSystem extends System {
  // The air around the body being stepped, where the scene's air has a place
  private around: Medium | undefined = undefined;

  constructor() {
    super('ReactionSystem', SystemPriorities.REACTION, 'logic');
  }

  update(deltaTime: number): void {
    const [holder] = this.world.getEntitiesWithComponents([ReactionMediumComponent]);
    const scene = holder?.tryGetComponent(ReactionMediumComponent);
    if (!scene) return;
    // The air's flow is the scene's wind, and what the scene's moves gave it is the air's
    const flow = this.world
      .getEntitiesWithComponents([AirFlowComponent])[0]
      ?.tryGetComponent(AirFlowComponent);
    if (flow) flow.field = scene.air && airFlowOf(scene.air, scene.placement);
    const motion = this.world
      .getEntitiesWithComponents([MotionImpulsesComponent])[0]
      ?.tryGetComponent(MotionImpulsesComponent);
    if (motion && motion.records.length > 0) {
      if (scene.air) scene.pushes.push(...pushesOf(motion.records, scene.placement));
      motion.records.length = 0;
    }
    if (scene.paused) return;
    const span = deltaTime * scene.timeScale;
    const steps = Math.min(MAX_STEPS, Math.max(1, Math.ceil(span / MAX_STEP)));
    const dt = span / steps;
    const { rules, medium, gas } = scene;
    const air = gas ? undefined : scene.air;
    const airField = scene.simulatedAir();
    if (!airField) scene.airField?.release();
    const bodies: ReactiveBodyComponent[] = [];
    for (const entity of this.world.getEntitiesWithComponents([ReactiveBodyComponent])) {
      const reactive = entity.tryGetComponent(ReactiveBodyComponent);
      if (reactive) bodies.push(reactive);
    }
    // Bodies move and change size slowly beside a step: who touches whom is found once
    const placed: Placed[] = bodies.map((reactive) => ({
      body: reactive.body,
      box: bodyBox(reactive.extent, reactive.base),
      gap: reactive.gap,
    }));
    const ground = this.world
      .getEntitiesWithComponents([ReactionSurfaceComponent])[0]
      ?.tryGetComponent(ReactionSurfaceComponent);
    // The cells under each body, for the ground's layer
    const under = ground
      ? placed.map((item) => footprint(ground.surface, ground.origin, item.box))
      : [];
    // A closed gas gives the layer no more vapour than it has, cell by cell: the CPU's step
    const field = gas ? undefined : ground?.simulated(rules);
    if (!field) ground?.field?.release();
    let over: Box | undefined;
    if (ground) {
      ground.heat = 0;
      ground.soaked = 0;
      ground.shed = 0;
      const { width, height, cellSize } = ground.surface.grid;
      const [x, y, z] = ground.origin;
      over = {
        center: [x + (width * cellSize) / 2, y + GROUND_AIR / 2, z + (height * cellSize) / 2],
        size: [width * cellSize, GROUND_AIR, height * cellSize],
      };
      ground.medium = air ? placedMedium(medium, ground.medium) : undefined;
    }
    if (air) this.around = placedMedium(medium, this.around);
    const wind = scene.windDirection;
    scene.contacts = findContacts(rules, placed).map((contact) => ({
      share: contact.share,
      conductance: contact.conductance,
      a: bodies[contact.a],
      b: bodies[contact.b],
      heat: 0,
      liquid: 0,
    }));
    scene.exposures = findExposures(placed, [
      wind[0] * medium.speed,
      wind[1] * medium.speed,
      wind[2] * medium.speed,
    ]).map((exposure) => ({
      immersed: exposure.immersed,
      view: exposure.view,
      source: bodies[exposure.source],
      target: bodies[exposure.target],
      heat: 0,
    }));
    // Coarse probe: bodies at the temperature of their surroundings exchange nothing by
    // radiation whoever they face
    const glowing = bodies.some(
      ({ body }) => body.mass > 0 && Math.abs(body.temperature - medium.surroundings) > 5,
    );
    const found = glowing ? findSights(placed) : [];
    scene.sights = found.map((sight) => ({
      a: bodies[sight.a],
      b: bodies[sight.b],
      area: sight.area,
      heat: 0,
    }));
    // Share of each body's surface that faces no other body, and the share the air reaches
    // freely: a surface facing another close by has only the gap's standing air
    const open = bodies.map(() => 1);
    const access = bodies.map(() => 1);
    found.forEach((sight) => {
      const closed = 1 - gapAccess(medium, rules.content.contact.air, sight.gap);
      for (const index of [sight.a, sight.b]) {
        const { area } = bodies[index].body;
        if (!(area > 0)) continue;
        open[index] -= sight.area / area;
        access[index] -= (closed * sight.area) / area;
      }
    });
    // K of the air each tied body lay in when it was last stepped
    const airAround = new Map<ReactiveBodyComponent, number>();
    const catches = findCatches(placed);
    // Bodies in a finite gas act on each other through it, so the gas is brought up to date
    // between steps rather than between bodies' whole spans
    for (let i = 0; i < steps; i++) {
      if (gas) sampleGas(rules, gas, medium);
      // W/K each body's surface exchanges through what touches it
      const touched = new Map<ReactiveBodyComponent, number>();
      for (const contact of scene.contacts) {
        const link = contactLink(touchingOf(contact));
        if (!link) continue;
        touched.set(contact.a, (touched.get(contact.a) ?? 0) + link.conductance);
        touched.set(contact.b, (touched.get(contact.b) ?? 0) + link.conductance);
      }
      for (const sight of scene.sights) {
        const link = radiantLink(sight.a.body, sight.b.body, sight.area);
        if (!link) continue;
        touched.set(sight.a, (touched.get(sight.a) ?? 0) + link.conductance);
        touched.set(sight.b, (touched.get(sight.b) ?? 0) + link.conductance);
      }
      const ties = new Map<ReactiveBodyComponent, AirTie>();
      // What each body asks of the air's cells in this step
      const draws = new Map<ReactiveBodyComponent, AirDraw>();
      bodies.forEach((reactive, index) => {
        const { box } = placed[index];
        const around = air ? sampleAir(rules, air, box, this.around!) : medium;
        // The cells the body lies in settle its convection in the air's own step
        const lies = air ? airOverlap(air, thickened(box)) : undefined;
        around.tied = !!lies && lies.cells.length > 0;
        around.open = Math.max(0, open[index]);
        around.access = Math.max(0, access[index]);
        const surface = reactive.body;
        if (surface.area > 0) {
          const exchange =
            (surfaceCoupling(rules, surface, around, reactive.sources) +
              (touched.get(reactive) ?? 0)) /
            surface.area;
          // Cut anew only when the exchange has changed in earnest: every new cut mixes a
          // little of each layer into its neighbours
          const cut = reactive.layerExchange;
          if (!(exchange < cut * RECUT) || !(exchange * RECUT > cut)) {
            reactive.layerExchange = exchange;
          }
        }
        layerBody(rules, reactive.layers, reactive.layerExchange);
        // Without an air that keeps books a body burns against the medium as it is offered
        if (!air) {
          reactive.burning = undefined;
          reactive.awaiting.length = 0;
        } else if (!reactive.burning) {
          reactive.burning = {
            granted: [],
            asked: [],
            reserved: new Float64Array(rules.substances.length),
            fed: 0,
            flame: 0,
            answered: 0,
          };
        }
        stepBody(rules, reactive.body, around, reactive.sources, dt, reactive.burning);
        if (air) {
          // What it asks to burn is asked of the room that much burning takes to find its
          // air, not of the room the flame it was granted last stood in: a starved flame
          // reaches further, not less far
          let asking = 0;
          for (const burn of reactive.burning!.asked) {
            const { def } = rules.reactions[burn.reaction];
            if (def.oxygenSupply === 'entrained') asking += (burn.mass * def.heat) / dt;
          }
          const reach = flameBox(flameReach(reactive.body, asking), box);
          const draw = drawOf(rules, air, thickened(reach), reactive, dt);
          if (draw) draws.set(reactive, draw);
        }
        if (lies && around.tied && reactive.body.mass > 0) {
          const coupling = airCoupling(rules, reactive.body, around);
          ties.set(reactive, {
            cells: lies.cells,
            conductances: lies.volumes.map((volume) => (coupling * volume) / lies.inside),
            temperature: reactive.body.temperature,
          });
          airAround.set(reactive, around.temperature);
        }
        around.open = 1;
        around.access = 1;
        around.tied = false;
        for (let k = 1; k < reactive.layers.length; k++) {
          stepInside(rules, reactive.layers[k], reactive.body, dt);
        }
        // What runs off falls on what lies under the body, and past that on the ground
        let left = 1;
        for (const caught of catches) {
          if (caught.source !== index) continue;
          drainLiquid(reactive.body, bodies[caught.target].body, caught.share / left);
          left -= caught.share;
        }
        if (reactive.drain) drainLiquid(reactive.body, reactive.drain.body);
        else if (ground) {
          ground.shed += shedOnto(ground.surface, under[index], reactive.body) / span;
        }
        if (gas) exchangeWithGas(reactive.body, gas);
      });
      // Heat through the contacts and between each body's layers, all together
      const links: HeatLink[] = [];
      const linked: number[] = [];
      scene.contacts.forEach((contact, index) => {
        const link = contactLink(touchingOf(contact));
        if (!link) return;
        links.push(link);
        linked.push(index);
      });
      const seen: number[] = [];
      scene.sights.forEach((sight, index) => {
        const link = radiantLink(sight.a.body, sight.b.body, sight.area);
        if (!link) return;
        seen.push(index, links.length);
        links.push(link);
      });
      for (const reactive of bodies) links.push(...layerLinks(reactive.layers));
      const conducted = conductThrough(rules, links, dt);
      linked.forEach((index, k) => {
        scene.contacts[index].heat += conducted[k] / span;
      });
      for (let k = 0; k < seen.length; k += 2) {
        scene.sights[seen[k]].heat += conducted[seen[k + 1]] / span;
      }
      wickAmong(rules, scene.contacts.map(touchingOf), dt).forEach((liquid, index) => {
        scene.contacts[index].liquid += liquid / span;
      });
      for (const exposure of scene.exposures) {
        exposure.heat +=
          exposeToFlame(
            rules,
            exposure.source.body,
            exposure.target.body,
            exposure,
            dt,
            exposure.source.burning,
          ) / span;
      }
      // After the flames: what a neighbour took of a flame's heat the air does not get
      if (air) {
        // The gas a body took leaves the cells as they are when the air hands it over, with
        // the J it holds there; the body's account pays for it in full and gets that back
        bodies.forEach(({ body }, index) => {
          depositIntoAir(air, flameBox(body.flame, placed[index].box), body);
        });
        if (scene.pushes.length > 0) {
          if (airField) airField.addPushes(scene.pushes);
          else pushAir(air, scene.pushes);
          scene.pushes = [];
        }
        if (airField) airField.addDraws(draws);
        else {
          for (const [reactive, drawn] of drawFromAir(rules, air, draws)) {
            receiveDrawn(rules, reactive, drawn);
          }
        }
      }
      if (ground) {
        bodies.forEach((reactive, index) => {
          const { box } = placed[index];
          const lift = box.center[1] - box.size[1] / 2 - ground.origin[1];
          const crossed = standIn(
            rules,
            ground.surface,
            under[index],
            reactive.body,
            box,
            lift,
            dt,
          );
          ground.heat +=
            (crossed.heat +
              restOn(rules, ground.surface, under[index], reactive.body, lift, dt, reactive.gap)) /
            span;
          ground.soaked += crossed.liquid / span;
        });
        const above = air && over ? sampleAir(rules, air, over, ground.medium!) : medium;
        if (field) {
          // The GPU takes the step; the mirror is settled for what was written into it
          settleSurface(rules, ground.surface);
          field.owed += dt;
        } else {
          stepSurface(rules, ground.surface, above, dt);
        }
        if (air && over) {
          const { exchange, substance } = ground.surface;
          giveToAir(
            air,
            over,
            substance.index,
            exchange.vapor - exchange.intake,
            exchange.vaporEnthalpy + exchange.heat - exchange.intakeEnthalpy,
          );
        }
        ground.vapor += settleWithAir(ground.surface, gas);
      }
      if (air) {
        // On the GPU the air's step is owed; the mirror keeps what was written into it
        if (airField) {
          airField.owed += dt;
          airField.setTies(ties);
        } else {
          for (const [reactive, heat] of advanceAir(rules, air, dt, ties)) {
            const kept = takeConvected(rules, reactive.body, heat, airAround.get(reactive)!);
            reactive.body.flows.convection += kept / dt;
          }
        }
        // What fell out of the air lands on the layer; the mirror is settled with the next step
        if (ground) drainFallen(air, ground.surface, ground.origin);
      }
      if (!gas) continue;
      settleGas(rules, gas);
      exchangeWithWalls(gas, scene.enclosure.temperature, scene.enclosure.conductance, dt);
      settleGas(rules, gas);
      if (scene.basin) drainCondensate(gas, scene.basin.body);
    }
    if (airField) {
      // What the GPU's steps read back since the last update moved between the air and the bodies
      for (const [key, drawn] of airField.takeDrawn()) {
        receiveDrawn(rules, key as ReactiveBodyComponent, drawn);
      }
      for (const [key, heat] of airField.takeExchanged()) {
        const reactive = key as ReactiveBodyComponent;
        const at = airAround.get(reactive);
        if (at === undefined) continue;
        const kept = takeConvected(rules, reactive.body, heat, at);
        reactive.body.flows.convection += kept / span;
      }
    }
  }
}
