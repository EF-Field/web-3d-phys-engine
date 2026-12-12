import { PropActions } from './actions';
import { PropBodies } from './PropBodies';
import { PropPiles } from './PropPiles';
import { PropWorld } from './PropWorld';
import type { PropInput, PropOutput } from './protocol';

/**
 * The loose props' simulation, off the main thread: one call (`run`) takes in everything that
 * happened since the last — colliders, character bodies, fields, props placed and retired, the
 * air, blasts, kicks, force fields and sweeps — acts on the heaps, clusters and bodies, steps the world on, and
 * writes every prop's pose into its field's output.
 */
export class PropSimulation {
  private readonly actions: PropActions;
  private readonly piles: PropPiles;
  private readonly bodies: PropBodies;

  private constructor(readonly world: PropWorld) {
    this.actions = new PropActions(world.rapier);
    this.piles = new PropPiles(world);
    this.bodies = new PropBodies(world);
  }

  static async create(): Promise<PropSimulation> {
    return new PropSimulation(await PropWorld.create());
  }

  run(input: PropInput): PropOutput {
    const world = this.world;
    world.applyStatics(input.statics);
    world.applyPushers(input.pushers);
    for (const change of input.fields) world.applyField(change);
    for (const command of input.commands) {
      const field = world.fields.get(command.field);
      if (!field) continue;
      if (command.kind === 'place') {
        world.placeProp(field, command.index, command.position, command.rotation, command.scale);
      } else {
        world.retireProp(field, command.index);
      }
    }
    this.actions.take(input);
    // What acts over the call acts over the time it simulates, not the time asked for
    const span = world.span(input.dt);
    // Before the piles: what a kick lifts out of them leaves with its velocity already
    this.bodies.kick(this.actions);
    this.piles.update(this.actions, span);
    this.bodies.update(this.actions, span);
    const start = performance.now();
    const stepped = world.step(input.dt);
    const stepMs = performance.now() - start;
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
        },
      });
    }
    return { stepped, stepMs, stats };
  }

  free(): void {
    this.world.free();
  }
}
