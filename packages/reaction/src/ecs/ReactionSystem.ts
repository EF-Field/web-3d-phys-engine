import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { System } from '@ecs/core/ecs/System';
import { drainLiquid } from '../core/body';
import { conduct, exposeToFlame, wick } from '../core/contact';
import {
  drainCondensate,
  exchangeWithGas,
  exchangeWithWalls,
  sampleGas,
  settleGas,
} from '../core/gas';
import { stepBody } from '../core/step';
import { ReactionMediumComponent } from './ReactionMediumComponent';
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
    const entities = this.world.getEntitiesWithComponents([ReactiveBodyComponent]);
    // Bodies in a finite gas act on each other through it, so the gas is brought up to date
    // between steps rather than between bodies' whole spans
    for (let i = 0; i < steps; i++) {
      if (gas) sampleGas(rules, gas, medium);
      for (const entity of entities) {
        const reactive = entity.tryGetComponent(ReactiveBodyComponent);
        if (!reactive) continue;
        stepBody(rules, reactive.body, medium, reactive.sources, dt);
        if (reactive.drain) drainLiquid(reactive.body, reactive.drain.body);
        if (gas) exchangeWithGas(reactive.body, gas);
      }
      for (const contact of scene.contacts) {
        conduct(rules, contact.a.body, contact.b.body, contact, dt);
        wick(rules, contact.a.body, contact.b.body, contact, dt);
      }
      for (const exposure of scene.exposures) {
        exposeToFlame(rules, exposure.source.body, exposure.target.body, exposure, dt);
      }
      if (!gas) continue;
      settleGas(rules, gas);
      exchangeWithWalls(gas, scene.enclosure.temperature, scene.enclosure.conductance, dt);
      settleGas(rules, gas);
      if (scene.basin) drainCondensate(gas, scene.basin.body);
    }
  }
}
