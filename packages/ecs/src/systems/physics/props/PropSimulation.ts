import { PropWatch } from './anomalies';
import { PropFacts } from './facts';
import { PropModels } from './models';
import { PropBodies } from './PropBodies';
import { PropPiles } from './PropPiles';
import { PropWorld } from './PropWorld';
import type { PropInput, PropOutput } from './protocol';

/**
 * The loose props' simulation, off the main thread: one call (`run`) takes in everything that
 * happened since the last — colliders, character bodies, fields, props placed and retired, the
 * wakes, the air, blasts, kicks, force fields and sweeps (PropFacts) — has each prop's level of
 * physics (PropModels, by the zones) work out what that does to it, steps the world on, and
 * writes every prop's pose into its field's output.
 */
export class PropSimulation {
  private readonly facts: PropFacts;
  private readonly models: PropModels;
  private readonly piles: PropPiles;
  private readonly bodies: PropBodies;
  private readonly watch = new PropWatch();

  private constructor(readonly world: PropWorld) {
    this.facts = new PropFacts(world.rapier);
    this.models = new PropModels(this.facts, world.kernels);
    this.piles = new PropPiles(world);
    this.bodies = new PropBodies(world);
  }

  static async create(): Promise<PropSimulation> {
    return new PropSimulation(await PropWorld.create());
  }

  run(input: PropInput): PropOutput {
    const start = performance.now();
    const world = this.world;
    world.applyStatics(input.statics);
    world.applyPushers(input.pushers);
    for (const change of input.fields) world.applyField(change);
    for (const command of input.commands) {
      const field = world.fields.get(command.field);
      if (!field) continue;
      if (command.kind === 'place') {
        world.placeProp(
          field,
          command.index,
          command.position,
          command.rotation,
          command.scale,
          command.mass,
          command.velocity,
        );
      } else {
        world.retireProp(field, command.index);
      }
    }
    this.facts.take(input);
    this.models.take(input);
    // What acts over the call acts over the time it simulates, not the time asked for
    const span = world.span(input.dt);
    // Before the piles: what a kick lifts out of them leaves with its velocity already
    this.bodies.kick(this.facts);
    const before = performance.now();
    this.piles.update(this.facts, this.models, span);
    const piled = performance.now();
    this.bodies.update(this.facts, this.models, span);
    const forced = performance.now();
    const lead = world.lead(input.dt);
    const stepped = world.step(input.dt, () => {
      this.piles.holdOn(this.facts, lead);
      this.bodies.holdOn(this.facts, lead);
    });
    const phases = {
      piles: piled - before,
      bodies: forced - piled,
      world: performance.now() - forced,
      stages: { ...this.piles.spent },
    };
    const stats: PropOutput['stats'] = [];
    for (const field of world.fields.values()) {
      world.writeBodies(field);
      const { moving, sleeping } = this.piles.count(field);
      field.publish();
      const pile = field.pile;
      stats.push({
        id: field.id,
        stats: {
          piled: pile?.size ?? 0,
          flying: pile?.airborne ?? 0,
          clustered: pile?.clustered ?? 0,
          clusters: pile?.clusters.length ?? 0,
          moving,
          sleeping,
          queued: pile?.queued ?? 0,
          ...this.piles.flightOf(field),
        },
      });
    }
    const anomalies = input.checks ? this.watch.check(input, world) : [];
    return { stepped, callMs: performance.now() - start, phases, stats, anomalies };
  }

  free(): void {
    this.world.free();
  }
}
