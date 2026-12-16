import { PropWatch } from './anomalies';
import { PropFacts } from '../facts/facts';
import { PropModels } from '../models/models';
import { PropBodies } from './PropBodies';
import { PropStages } from './PropStages';
import { PropShards } from './PropShards';
import { PropWorld } from './PropWorld';
import type { PropInput, PropOutput } from '../protocol';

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
  private readonly stages: PropStages;
  private readonly bodies: PropBodies;
  private readonly shards: PropShards;
  private readonly watch = new PropWatch();

  private constructor(readonly world: PropWorld) {
    this.facts = new PropFacts(world.rapier);
    this.models = new PropModels(this.facts, world.kernels);
    this.stages = new PropStages(world);
    this.bodies = new PropBodies(world);
    this.shards = new PropShards(world);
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
    // Before the modules: what a kick lifts out of them leaves with its velocity already
    this.bodies.kick(this.facts);
    const before = performance.now();
    this.stages.update(this.facts, this.models, span);
    const staged = performance.now();
    this.bodies.update(this.facts, this.models, span);
    const forced = performance.now();
    this.shards.update(this.facts, this.models, span);
    const shattered = performance.now();
    const lead = world.lead(input.dt);
    const stepped = world.step(input.dt, () => {
      this.stages.holdOn(this.facts, lead);
      this.bodies.holdOn(this.facts, lead);
    });
    const phases = {
      modules: staged - before,
      bodies: forced - staged,
      shards: shattered - forced,
      world: performance.now() - shattered,
      stages: { ...this.stages.spent },
    };
    const stats: PropOutput['stats'] = [];
    for (const field of world.fields.values()) {
      world.writeBodies(field);
      stats.push({ id: field.id, stats: this.stages.stats(field) });
      field.publish();
    }
    const anomalies = input.checks ? this.watch.check(input, world) : [];
    return { stepped, callMs: performance.now() - start, phases, stats, anomalies };
  }

  free(): void {
    this.world.free();
  }
}
