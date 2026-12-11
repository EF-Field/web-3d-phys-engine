import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { System } from '@ecs/core/ecs/System';
import { airOverlap, depositIntoAir, drainFallen, giveToAir, sampleAir } from '../air/coupling';
import type { Air } from '../air/air';
import { drawFromAir, type AirDraw } from '../air/draws';
import type { AirTie } from '../air/ties';
import { advanceAir } from '../air/step';
import { drainLiquid, type Body } from '../core/body';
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
import { gapAccess, type Medium } from '../core/medium';
import { airCoupling, stepBody, stepInside, surfaceCoupling, takeConvected } from '../core/step';
import { footprint, restOn, settleWithAir, shedOnto, standIn } from '../surface/coupling';
import { stepSurface } from '../surface/step';
import { settleSurface } from '../surface/surface';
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
 * What a body took of the air's gases over its step as a draw on the cells `box` overlaps,
 * entered into `claimed` (kg per gas and cell taken in this step so far); undefined where it took nothing or lies beyond the grid. The intake
 * leaves the body's account: the J it was reckoned to bring is charged to the heat the body
 * gives the air, and what the air says the gas held when it left its cells is given back.
 */
function drawOf(air: Air, box: Box, body: Body, claimed: Float64Array): AirDraw | undefined {
  const { exchange } = body;
  if (!air.gases.some((s) => exchange.intake[s] > 0)) return undefined;
  let overlap = airOverlap(air, box);
  const total = overlap.inside + overlap.outside;
  const inside = total > 0 ? overlap.inside / total : 1;
  // A body with no volume of its own lies within one cell
  if (overlap.cells.length === 0) {
    overlap = airOverlap(air, { center: box.center, size: [1e-6, 1e-6, 1e-6] });
  }
  if (overlap.cells.length === 0 || !(overlap.inside > 0)) return undefined;
  const masses = new Map<number, number[]>();
  for (const s of air.gases) {
    const wanted = exchange.intake[s] * inside;
    if (!(wanted > 0)) continue;
    // From each cell in proportion to what it has left, as far as the copy here knows
    const left = overlap.cells.map((c) =>
      Math.max(0, air.masses[s * air.cells + c] - claimed[s * air.cells + c]),
    );
    const held = left.reduce((sum, mass) => sum + mass, 0);
    const parts = overlap.cells.map((c, k) =>
      held > 0 ? (wanted * left[k]) / held : (wanted * overlap.volumes[k]) / overlap.inside,
    );
    overlap.cells.forEach((c, k) => {
      claimed[s * air.cells + c] += parts[k];
    });
    masses.set(s, parts);
  }
  exchange.heat -= exchange.intakeEnthalpy;
  exchange.intake.fill(0);
  exchange.intakeEnthalpy = 0;
  return { cells: overlap.cells, masses };
}

/** Steps every reactive body through the scene's medium, at the medium's time scale. */
export class ReactionSystem extends System {
  // The air around the body being stepped, where the scene's air has a place
  private around: Medium | undefined = undefined;

  constructor() {
    super('ReactionSystem', SystemPriorities.REACTION, 'logic');
  }

  update(deltaTime: number): void {
    const scene = this.world
      .getEntitiesWithComponents([ReactionMediumComponent])[0]
      ?.tryGetComponent(ReactionMediumComponent);
    if (!scene || scene.paused) return;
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
      // What the bodies stepped so far in this step took out of each cell: the next one is
      // offered what is left
      const draws = new Map<ReactiveBodyComponent, AirDraw>();
      const claimed = air ? new Float64Array(rules.substances.length * air.cells) : undefined;
      bodies.forEach((reactive, index) => {
        const { box } = placed[index];
        const around = air ? sampleAir(rules, air, box, this.around!) : medium;
        // The cells the body lies in settle its convection in the air's own step
        const lies = air ? airOverlap(air, thickened(box)) : undefined;
        around.tied = !!lies && lies.cells.length > 0;
        // A flame takes its oxygen from the cells it stands in, not from the room its fuel
        // takes up
        const reach = flameBox(reactive.body.flame, box);
        const feeds = air ? airOverlap(air, thickened(reach)) : undefined;
        if (air && claimed && feeds && feeds.cells.length > 0) {
          // The part of the flame beyond the grid draws on the atmosphere, in step with the
          // part inside: the cells have to cover only their share
          const inside = feeds.inside / (feeds.inside + feeds.outside);
          const supply = new Float64Array(rules.substances.length);
          for (const s of air.gases) {
            for (const c of feeds.cells) {
              const i = s * air.cells + c;
              supply[s] += Math.max(0, air.masses[i] - claimed[i]) / inside;
            }
          }
          around.supply = supply;
        }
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
        stepBody(rules, reactive.body, around, reactive.sources, dt);
        if (air && claimed) {
          const draw = drawOf(air, thickened(reach), reactive.body, claimed);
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
          exposeToFlame(rules, exposure.source.body, exposure.target.body, exposure, dt) / span;
      }
      // After the flames: what a neighbour took of a flame's heat the air does not get
      if (air) {
        // The gas a body took leaves the cells as they are when the air hands it over, with
        // the J it holds there; the body's account pays for it in full and gets that back
        bodies.forEach((reactive, index) => {
          const { body } = reactive;
          const burnt = draws.get(reactive)?.masses.get(rules.oxygen.index);
          const total = burnt?.reduce((sum, mass) => sum + mass, 0) ?? 0;
          depositIntoAir(
            air,
            flameBox(body.flame, placed[index].box),
            body,
            burnt && total > 0
              ? { cells: draws.get(reactive)!.cells, weights: burnt.map((mass) => mass / total) }
              : undefined,
          );
        });
        if (airField) airField.addDraws(draws);
        else {
          for (const [reactive, drawn] of drawFromAir(rules, air, draws)) {
            reactive.body.exchange.heat += drawn.enthalpy;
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
        (key as ReactiveBodyComponent).body.exchange.heat += drawn.enthalpy;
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
