import { SpatialGrid } from '@ecs/core/spatial/SpatialGrid';
import { airOverlap, depositIntoAir, drainFallen, giveToAir, sampleAir } from '../air/coupling';
import type { Air } from '../air/air';
import { drawFromAir, type AirDraw } from '../air/draws';
import type { AirTie } from '../air/ties';
import { pushAir } from '../air/momentum';
import { advanceAir } from '../air/step';
import { drainLiquid } from '../core/body';
import {
  conductThrough,
  contactLink,
  exposeToFire,
  FireHeat,
  radiantLink,
  wickAmong,
  type HeatLink,
  type Touching,
} from '../core/contact';
import { coverInCrowd, crowdExchange, findCrowd, radiateInCrowd, type Crowd } from '../core/crowd';
import { findFires, type Fire } from '../core/fire';
import { findFireLight, lightByFires, type FireLight } from '../core/fireLight';
import { layerBody, layerLinks } from '../core/layers';
import {
  type Box,
  bodyBox,
  findCatches,
  findContacts,
  findSights,
  SightMemo,
  findExposures,
  flameBox,
  type Placed,
  type PlacedCatch,
  type Vec3,
} from '../core/geometry';
import {
  drainCondensate,
  exchangeWithGas,
  exchangeWithWalls,
  sampleGas,
  settleGas,
} from '../core/gas';
import { flameBase, flameReach } from '../core/flame';
import { gapAccess, type Medium } from '../core/medium';
import {
  burnGranted,
  airCoupling,
  stepBody,
  stepInside,
  surfaceCoupling,
  takeConvected,
} from '../core/step';
import type { Rules } from '../core/rules';
import { footprint, restOn, settleWithAir, shedOnto, standIn } from '../surface/coupling';
import { stepSurface } from '../surface/step';
import { settleSurface } from '../surface/surface';
import type { GasVolume } from '../core/gas';
import type { SurfaceField } from '../gpu/SurfaceField';
import { drawOf, receiveDrawn, thickened } from './airDraws';
import type { AirStepper, Carrier, Ground, ReactionScene } from './types';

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
  a: Carrier;
  b: Carrier;
}): Touching {
  return {
    share: contact.share,
    conductance: contact.conductance,
    a: contact.a.body,
    b: contact.b.body,
  };
}

function bySource(catches: readonly PlacedCatch[]): Map<number, PlacedCatch[]> {
  const found = new Map<number, PlacedCatch[]>();
  for (const caught of catches) {
    const same = found.get(caught.source);
    if (same) same.push(caught);
    else found.set(caught.source, [caught]);
  }
  return found;
}

// A medium of the scene's kind to sample a place of the air into; what lies beyond the air
// (the surroundings it radiates to) stays the scene's
function placedMedium(scene: Medium, into: Medium | undefined): Medium {
  const medium = into ?? { ...scene, vapor: new Float64Array(scene.vapor.length) };
  medium.surroundings = scene.surroundings;
  return medium;
}

/**
 * What one update works on: the scene's carriers and where they lie, found once (bodies move
 * and change size slowly beside a step), and the step it is cut into.
 */
interface Frame {
  scene: ReactionScene;
  rules: Rules;
  medium: Medium;
  gas: GasVolume | undefined;
  air: Air | undefined;
  // The air as the GPU steps it, where it does
  airField: AirStepper | undefined;
  bodies: Carrier[];
  placed: Placed[];
  ground: Ground | undefined;
  // The cells of the ground's layer under each body
  under: ReturnType<typeof footprint>[];
  // The ground as the GPU steps it, where it does
  field: SurfaceField | undefined;
  // The air right over the ground's layer
  over: Box | undefined;
  // The bodies that radiate at each other through the cells of a grid
  crowd: Crowd | undefined;
  // The fires, the carriers burning in each, and what they send over the bodies of the crowd
  fires: Fire[];
  burningIn: Carrier[][];
  light: FireLight | undefined;
  // Share of each body's surface that faces no other body, and the share the air reaches
  // freely: a surface facing another close by has only the gap's standing air
  open: number[];
  access: number[];
  // What lies under what, by the body above, looked for when the first has something run off it
  catches: Map<number, PlacedCatch[]> | undefined;
  // K of the air each tied body lay in when it was last stepped
  airAround: Map<Carrier, number>;
  // Seconds of the whole update and of one step of it
  span: number;
  dt: number;
}

/**
 * Steps every carrier through the scene's medium, at the medium's time scale. An update
 * finds who lies where (`gather`), then in every step lets each body run its own laws against
 * what surrounds it (`stepBodies`), settles what passes between the bodies (`settleBetween`),
 * hands what they gave and asked to the air (`handToAir`), steps the ground (`stepGround`) and
 * the air (`advance`).
 */
export class ReactionStep {
  // The air around the body being stepped, where the scene's air has a place
  private around: Medium | undefined = undefined;
  // What the bodies that stay where they are see of each other, from one update to the next
  private readonly sights = new SightMemo();
  // What the bodies are looked for in, kept so that a search allocates nothing for it: each lays
  // them out at the width its own reach asks for. The pairs near each other, and what lies under
  // what
  private readonly pairs = new SpatialGrid(1);
  private readonly columns = new SpatialGrid(1, { planar: true });

  /** `deltaTime` seconds of the scene: its `carriers`, over `ground` where it has one. */
  update(
    scene: ReactionScene,
    carriers: readonly Carrier[],
    ground: Ground | undefined,
    deltaTime: number,
  ): void {
    if (scene.paused) return;
    const span = deltaTime * scene.timeScale;
    const steps = Math.min(MAX_STEPS, Math.max(1, Math.ceil(span / MAX_STEP)));
    const frame = this.gather(scene, carriers, ground, span, span / steps);
    const { rules, gas, air, airField } = frame;
    // Bodies in a finite gas act on each other through it, so the gas is brought up to date
    // between steps rather than between bodies' whole spans
    for (let i = 0; i < steps; i++) {
      if (gas) sampleGas(rules, gas, frame.medium);
      const { ties, draws } = this.stepBodies(frame);
      this.settleBetween(frame);
      // After the flames: what a neighbour took of a flame's heat the air does not get
      if (air) this.handToAir(frame, draws);
      if (ground) this.stepGround(frame, ground);
      if (air) this.advance(frame, air, ties);
      if (!gas) continue;
      settleGas(rules, gas);
      exchangeWithWalls(gas, scene.enclosure.temperature, scene.enclosure.conductance, frame.dt);
      settleGas(rules, gas);
      if (scene.basin) drainCondensate(gas, scene.basin.body);
    }
    if (airField) {
      // What the GPU's steps read back since the last update moved between the air and the bodies
      // An answer comes frames after its asking: a carrier gone meanwhile took its askings along
      const present = new Set<unknown>(carriers);
      for (const [key, drawn] of airField.takeDrawn()) {
        if (present.has(key)) receiveDrawn(rules, key as Carrier, drawn);
      }
      for (const [key, heat] of airField.takeExchanged()) {
        const reactive = key as Carrier;
        const at = frame.airAround.get(reactive);
        if (at === undefined) continue;
        const kept = takeConvected(rules, reactive.body, heat, at);
        reactive.body.flows.convection += kept / span;
      }
    }
  }

  // Who lies where and who meets whom, for the update's whole span
  private gather(
    scene: ReactionScene,
    carriers: readonly Carrier[],
    ground: Ground | undefined,
    span: number,
    dt: number,
  ): Frame {
    const { rules, medium, gas } = scene;
    const air = gas ? undefined : scene.air;
    const airField = scene.simulatedAir();
    if (!airField) scene.airField?.release();
    const bodies = carriers as Carrier[];
    const placed: Placed[] = bodies.map((reactive) => {
      const { room, base } = reactive;
      return {
        body: reactive.body,
        box: room
          ? { center: [base[0], base[1] + room[1] / 2, base[2]], size: room }
          : bodyBox(reactive.extent, base),
        gap: reactive.gap,
      };
    });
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
    scene.contacts = findContacts(rules, placed, this.pairs).map((contact) => ({
      share: contact.share,
      conductance: contact.conductance,
      a: bodies[contact.a],
      b: bodies[contact.b],
      heat: 0,
      liquid: 0,
    }));
    // Coarse probe: bodies at the temperature of their surroundings exchange nothing by
    // radiation whoever they face
    const glowing = bodies.some(
      ({ body }) => body.mass > 0 && Math.abs(body.temperature - medium.surroundings) > 5,
    );
    const loose: number[] = [];
    const apart: number[] = [];
    bodies.forEach(({ crowded }, index) => (crowded ? loose : apart).push(index));
    const found = glowing
      ? findSights(
          apart.map((index) => placed[index]),
          this.sights,
          this.pairs,
        )
      : [];
    for (const sight of found) {
      sight.a = apart[sight.a];
      sight.b = apart[sight.b];
    }
    // A heap shows through the faces of its room no more surface than its pieces have
    const shows = bodies.map(({ room, body }) => {
      if (!room) return 1;
      const [x, y, z] = room;
      const faces = 2 * (x * y + y * z + z * x);
      return faces > 0 ? Math.min(1, body.area / faces) : 0;
    });
    for (const sight of found) sight.area *= Math.min(shows[sight.a], shows[sight.b]);
    scene.sights = found.map((sight) => ({
      a: bodies[sight.a],
      b: bodies[sight.b],
      area: sight.area,
      heat: 0,
    }));
    const open = bodies.map(() => 1);
    const access = bodies.map(() => 1);
    // A heap's pieces face each other: the world has the heap's outside, and the air between
    // the pieces stands as in a gap as wide as they lie apart
    bodies.forEach(({ room, body }, index) => {
      if (!room || !(body.area > 0)) return;
      const [x, y, z] = room;
      const outside = Math.min(1, (2 * (x * y + y * z + z * x)) / body.area);
      const apart = (2 * x * y * z) / body.area;
      open[index] = outside;
      access[index] = outside + (1 - outside) * gapAccess(medium, rules.content.contact.air, apart);
    });
    found.forEach((sight) => {
      const closed = 1 - gapAccess(medium, rules.content.contact.air, sight.gap);
      for (const index of [sight.a, sight.b]) {
        const { area } = bodies[index].body;
        if (!(area > 0)) continue;
        open[index] -= sight.area / area;
        access[index] -= (closed * sight.area) / area;
      }
    });
    const crowd = glowing && loose.length > 1 ? findCrowd(placed, loose, this.pairs) : undefined;
    if (crowd) coverInCrowd(crowd, medium, rules.content.contact.air, open, access);
    const fires = findFires(rules, placed);
    const burningIn = fires.map((fire) => fire.members.map((index) => bodies[index]));
    // A fire stands outside what burns in it, where its air is: of a body in it, its gases wash
    // and its radiation falls on the surface that faces no other body. A leaf under others is
    // heated by those others, not by the fire
    const blowing: Vec3 = [wind[0] * medium.speed, wind[1] * medium.speed, wind[2] * medium.speed];
    const light =
      fires.length > 0 && loose.length > 0
        ? findFireLight(placed, loose, fires, blowing, open, this.pairs)
        : undefined;
    const exposures = findExposures(placed, fires, blowing, apart);
    for (const exposure of light?.near ?? []) exposures.push(exposure);
    scene.exposures = exposures.map((exposure) => ({
      immersed: exposure.immersed * Math.max(0, open[exposure.target]),
      view: exposure.view * Math.max(0, open[exposure.target]),
      flame: fires[exposure.source].flame,
      sources: burningIn[exposure.source],
      target: bodies[exposure.target],
      heat: 0,
    }));
    return {
      scene,
      rules,
      medium,
      gas,
      air,
      airField,
      bodies,
      placed,
      ground,
      under,
      field,
      over,
      crowd,
      fires,
      burningIn,
      light,
      open,
      access,
      catches: undefined,
      airAround: new Map(),
      span,
      dt,
    };
  }

  // Every body's own step against what surrounds it: its laws, its layers, what runs off it.
  // Returns what ties each to the air's cells and what each asks of them
  private stepBodies(frame: Frame): {
    ties: Map<Carrier, AirTie>;
    draws: Map<Carrier, AirDraw>;
  } {
    const { scene, rules, medium, gas, air, bodies, placed, ground, under, catches, span, dt } =
      frame;
    // W/K each body's surface exchanges through what touches it
    const touched = new Map<Carrier, number>();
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
    frame.crowd?.members.forEach((index, m) => {
      const exchange = crowdExchange(placed[index], frame.crowd!.seen[m]);
      touched.set(bodies[index], (touched.get(bodies[index]) ?? 0) + exchange);
    });
    const ties = new Map<Carrier, AirTie>();
    // What each body asks of the air's cells in this step
    const draws = new Map<Carrier, AirDraw>();
    bodies.forEach((reactive, index) => {
      const { box } = placed[index];
      // The mirror holds the gases and heat the GPU's air has where something reads them
      frame.airField?.watch(thickened(box));
      const around = air ? sampleAir(rules, air, box, this.around!) : medium;
      // The cells the body lies in settle its convection in the air's own step
      const lies = air ? airOverlap(air, thickened(box)) : undefined;
      around.tied = !!lies && lies.cells.length > 0;
      around.open = Math.max(0, frame.open[index]);
      around.access = Math.max(0, frame.access[index]);
      const surface = reactive.body;
      if (surface.area > 0) {
        const exchange =
          (surfaceCoupling(rules, surface, around, reactive.acting) +
            (touched.get(reactive) ?? 0)) /
          surface.area;
        // Cut anew only when the exchange has changed in earnest: every new cut mixes a
        // little of each layer into its neighbours
        const cut = reactive.layerExchange;
        if (!(exchange < cut * RECUT) || !(exchange * RECUT > cut)) {
          reactive.layerExchange = exchange;
        }
      }
      if (air && reactive.burning) burnGranted(rules, surface, reactive.burning);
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
          covered: 0,
          rising: new Float64Array(rules.reactions.length),
        };
      }
      stepBody(rules, reactive.body, around, reactive.acting, dt, reactive.burning);
      if (air) {
        // What it asks to burn is asked of the room that much burning takes to find its
        // air, not of the room the flame it was granted last stood in: a starved flame
        // reaches further, not less far
        let asking = 0;
        for (const burn of reactive.burning!.asked) {
          const { def } = rules.reactions[burn.reaction];
          if (def.oxygenSupply === 'entrained') asking += (burn.mass * def.heat) / dt;
        }
        const reach = flameBox(flameReach(flameBase(reactive.body), asking), box);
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
        frame.airAround.set(reactive, around.temperature);
      }
      around.open = 1;
      around.access = 1;
      around.tied = false;
      for (let k = 1; k < reactive.layers.length; k++) {
        stepInside(rules, reactive.layers[k], reactive.body, dt);
      }
      // What runs off falls on what lies under the body, and past that on the ground
      if (reactive.body.effluent.liquid.some((kg) => kg > 0)) {
        frame.catches ??= bySource(findCatches(placed, this.columns));
        let left = 1;
        for (const caught of frame.catches.get(index) ?? []) {
          drainLiquid(reactive.body, bodies[caught.target].body, caught.share / left);
          left -= caught.share;
        }
      }
      if (reactive.drain) drainLiquid(reactive.body, reactive.drain.body);
      else if (ground) {
        ground.shed += shedOnto(ground.surface, under[index], reactive.body) / span;
      }
      if (gas) exchangeWithGas(reactive.body, gas);
    });
    return { ties, draws };
  }

  // What passes between the bodies in a step: heat through the contacts, by radiation and
  // between each body's layers, all together; liquid along the contacts; the flames' heat
  private settleBetween(frame: Frame): void {
    const { scene, rules, bodies, span, dt } = frame;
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
    if (frame.crowd) radiateInCrowd(rules, frame.crowd, frame.placed, dt);
    wickAmong(rules, scene.contacts.map(touchingOf), dt).forEach((liquid, index) => {
      scene.contacts[index].liquid += liquid / span;
    });
    // By the fire it is of: what its flames have left to give
    const heats = new Map<Carrier[], FireHeat>();
    for (const sources of frame.burningIn) heats.set(sources, new FireHeat(sources, dt));
    // Far first: what a flame sends out leaves it whoever stands close by
    if (frame.light) {
      lightByFires(rules, frame.light, frame.fires, [...heats.values()], frame.placed, dt);
    }
    for (const exposure of scene.exposures) {
      const fire = heats.get(exposure.sources)!;
      exposure.heat +=
        exposeToFire(rules, exposure.flame, fire, exposure.target.body, exposure, dt) / span;
    }
    for (const fire of heats.values()) fire.close();
  }

  // What the bodies gave the air, what the world pushed it with and what the bodies ask of it
  private handToAir(frame: Frame, draws: Map<Carrier, AirDraw>): void {
    const { scene, rules, airField, bodies, placed } = frame;
    const air = frame.air!;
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

  // The bodies standing in and resting on the ground's layer, the layer's own step and what
  // it gives the air over it
  private stepGround(frame: Frame, ground: Ground): void {
    const { rules, medium, gas, air, bodies, placed, under, field, over, span, dt } = frame;
    bodies.forEach((reactive, index) => {
      const { box } = placed[index];
      const lift = box.center[1] - box.size[1] / 2 - ground.origin[1];
      const crossed = standIn(rules, ground.surface, under[index], reactive.body, box, lift, dt);
      ground.heat +=
        (crossed.heat +
          restOn(rules, ground.surface, under[index], reactive.body, lift, dt, reactive.gap)) /
        span;
      ground.soaked += crossed.liquid / span;
    });
    if (over) frame.airField?.watch(over);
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

  // The air's own step, the bodies tied to its cells exchanging heat with them in it
  private advance(frame: Frame, air: Air, ties: Map<Carrier, AirTie>): void {
    const { rules, airField, ground, scene, dt } = frame;
    // On the GPU the air's step is owed; the mirror keeps what was written into it
    if (airField) {
      airField.owed += dt;
      airField.setTies(ties);
      airField.setForces(scene.forces);
    } else {
      for (const [reactive, heat] of advanceAir(rules, air, dt, ties, scene.forces)) {
        const kept = takeConvected(rules, reactive.body, heat, frame.airAround.get(reactive)!);
        reactive.body.flows.convection += kept / dt;
      }
    }
    // What fell out of the air lands on the layer; the mirror is settled with the next step
    if (ground) drainFallen(air, ground.surface, ground.origin);
  }
}
