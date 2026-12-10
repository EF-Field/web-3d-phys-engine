import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { System } from '@ecs/core/ecs/System';
import { drainLiquid } from '../core/body';
import { conduct, exposeToFlame, wick } from '../core/contact';
import { bodyBox, findContacts, findExposures, type Placed } from '../core/geometry';
import {
  drainCondensate,
  exchangeWithGas,
  exchangeWithWalls,
  sampleGas,
  settleGas,
} from '../core/gas';
import { stepBody } from '../core/step';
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

/** Steps every reactive body through the scene's medium, at the medium's time scale. */
export class ReactionSystem extends System {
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
    const bodies: ReactiveBodyComponent[] = [];
    for (const entity of this.world.getEntitiesWithComponents([ReactiveBodyComponent])) {
      const reactive = entity.tryGetComponent(ReactiveBodyComponent);
      if (reactive) bodies.push(reactive);
    }
    // Bodies move and change size slowly beside a step: who touches whom is found once
    const placed: Placed[] = bodies.map((reactive) => ({
      body: reactive.body,
      box: bodyBox(reactive.body, reactive.base),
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
    if (ground) {
      ground.heat = 0;
      ground.soaked = 0;
      ground.shed = 0;
    }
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
    // Bodies in a finite gas act on each other through it, so the gas is brought up to date
    // between steps rather than between bodies' whole spans
    for (let i = 0; i < steps; i++) {
      if (gas) sampleGas(rules, gas, medium);
      bodies.forEach((reactive, index) => {
        stepBody(rules, reactive.body, medium, reactive.sources, dt);
        if (reactive.drain) drainLiquid(reactive.body, reactive.drain.body);
        else if (ground) {
          ground.shed += shedOnto(ground.surface, under[index], reactive.body) / span;
        }
        if (gas) exchangeWithGas(reactive.body, gas);
      });
      for (const contact of scene.contacts) {
        contact.heat += conduct(rules, contact.a.body, contact.b.body, contact, dt) / span;
        contact.liquid += wick(rules, contact.a.body, contact.b.body, contact, dt) / span;
      }
      for (const exposure of scene.exposures) {
        exposure.heat +=
          exposeToFlame(rules, exposure.source.body, exposure.target.body, exposure, dt) / span;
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
        if (field) {
          // The GPU takes the step; the mirror is settled for what was written into it
          settleSurface(rules, ground.surface);
          field.owed += dt;
        } else {
          stepSurface(rules, ground.surface, medium, dt);
        }
        ground.vapor += settleWithAir(ground.surface, gas);
      }
      if (!gas) continue;
      settleGas(rules, gas);
      exchangeWithWalls(gas, scene.enclosure.temperature, scene.enclosure.conductance, dt);
      settleGas(rules, gas);
      if (scene.basin) drainCondensate(gas, scene.basin.body);
    }
  }
}
