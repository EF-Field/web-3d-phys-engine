import { ParticleRandom } from '../../../rendering/particles/random';
import { BoxContacts } from '../models/boxContacts';
import { FieldRows } from '../models/fieldRows';
import { PropFlight } from '../models/flight';
import { RESTING } from '../modules/Flight';
import type { PropModule, PropStep } from '../modules/PropModule';
import type { PropFacts } from '../facts/facts';
import type { PropModels } from '../models/models';
import type { PropField, PropWorld } from './PropWorld';
import { type FieldStats, PropState } from '../protocol';

/**
 * Takes the fields composed of modules (PropField.modules) through the stages of a call: what
 * happens to the props (PropFacts), as the level of physics where each lies answers it
 * (PropModels), each module answering for the props it holds. What the stages are and in which
 * order they come is PropModule's; nothing here knows what kind of props a field has. The props'
 * bodies themselves are PropBodies'.
 */
export class PropStages {
  private readonly random = new ParticleRandom(0x9e1e);
  private readonly flight: PropFlight;
  private readonly sampler: FieldRows;
  private readonly contacts: BoxContacts;

  /** Milliseconds the last update spent in each of its stages, over every field. */
  readonly spent: Record<string, number> = {};

  constructor(private readonly world: PropWorld) {
    this.flight = new PropFlight(world.kernels);
    this.sampler = new FieldRows(world.kernels);
    this.contacts = new BoxContacts(world.kernels);
  }

  /** Moves every field's modules on by `dt` seconds under what acts on their props. */
  update(facts: PropFacts, models: PropModels, dt: number): void {
    const { world, random, flight, sampler, contacts } = this;
    world.index.step();
    for (const stage in this.spent) this.spent[stage] = 0;
    for (const field of world.fields.values()) {
      const { modules } = field;
      if (!modules) continue;
      const { rows, all, free } = modules;
      const posed = (index: number) => field.write(index, rows.pose, index * 7);
      const tools = { random, flight, sampler, contacts };
      const step = { world, field, facts, models, dt, ...tools, posed };
      this.stage('rest', all, step);
      // What flies is kicked before what rests, or what a kick lifts would be kicked twice
      const lying = all.filter((module) => module !== free);
      this.timed('kick', () => {
        for (const kick of facts.kicks) {
          free.kick?.(step, kick);
          for (const module of lying) module.kick?.(step, kick);
        }
      });
      this.timed('strike', () => {
        for (const sweep of facts.sweeps) for (const module of all) module.strike?.(step, sweep);
      });
      if (!(dt > 0)) continue;
      this.stage('hold', all, step);
      this.stage('takeIn', all, step);
      this.stage('wind', all, step);
      this.timed('shove', () => {
        for (const wake of facts.wakes) for (const module of all) module.shove?.(step, wake);
      });
      this.stage('exchange', all, step);
      rows.time += dt;
      this.stage('move', all, step);
      this.stage('gather', all, step);
    }
  }

  private stage(
    name: 'rest' | 'hold' | 'takeIn' | 'wind' | 'exchange' | 'move' | 'gather',
    modules: readonly PropModule[],
    step: PropStep,
  ): void {
    this.timed(name, () => {
      for (const module of modules) module[name]?.(step);
    });
  }

  private timed(stage: string, run: () => void): void {
    const start = performance.now();
    run();
    this.spent[stage] = (this.spent[stage] ?? 0) + performance.now() - start;
  }

  /**
   * The force fields' forces on the bodies the modules have in the world, worked out again where
   * they have come to between two steps of one call (PropWorld.step). `lead`: PropWorld.lead.
   */
  holdOn(facts: PropFacts, lead: number): void {
    if (facts.field.sources.length === 0) return;
    for (const { modules } of this.world.fields.values()) {
      for (const module of modules?.all ?? []) module.holdOn?.(facts, lead);
    }
  }

  /** Where a field's props are and how those flying fare; writes the states the call changed. */
  stats(field: PropField): FieldStats {
    const { modules } = field;
    return {
      piled: modules?.sizeOf(PropState.PILED) ?? 0,
      flying: modules?.sizeOf(PropState.FLYING) ?? 0,
      clustered: modules?.clusters?.size ?? 0,
      clusters: modules?.clusters?.list.length ?? 0,
      queued: modules?.embodied?.size ?? 0,
      ...this.restate(field),
      ...flightOf(field),
    };
  }

  // Writes the states the call changed (PropField.restate): how many of the field's props move and
  // sleep. Of those with bodies only a body falls asleep or wakes, and every other prop says so when it becomes
  // something else (PropRows.restated, PropField.rebodied), so only those are looked at
  private restate(field: PropField): { moving: number; sleeping: number } {
    let sleeping = 0;
    field.beginStates();
    for (const i of field.live) {
      const state = stateOf(field, i);
      if (state === PropState.ASLEEP) sleeping++;
      field.restate(i, state);
    }
    for (const changed of [field.rebodied, field.modules?.rows.restated ?? []]) {
      for (const i of changed) field.restate(i, stateOf(field, i));
      changed.length = 0;
    }
    const { modules } = field;
    return {
      moving: field.live.size - sleeping + (modules?.sizeOf(PropState.MOVING) ?? 0),
      sleeping: sleeping + (modules?.sizeOf(PropState.ASLEEP) ?? 0),
    };
  }
}

function stateOf({ modules, bodies }: PropField, index: number): number {
  const holder = modules?.rows.holderOf(index);
  if (holder) return holder.state;
  const body = bodies[index];
  if (!body) return PropState.DORMANT;
  return body.isSleeping() ? PropState.ASLEEP : PropState.MOVING;
}

// How a field's props flying without bodies fare (FieldStats)
function flightOf({ modules, struck, packed, unit }: PropField) {
  const flight = { carried: 0, packed: 0, slow: 0, speed: 0 };
  let n = 0;
  modules?.flight?.drifting((index, velocity, v) => {
    const x = velocity[v];
    const y = velocity[v + 1];
    const z = velocity[v + 2];
    const speed = Math.sqrt(x * x + y * y + z * z) / unit;
    if (struck[index] !== 0) flight.carried++;
    if (packed[index]) flight.packed++;
    if (speed < RESTING) flight.slow++;
    flight.speed += speed;
    n++;
  });
  if (n > 0) flight.speed /= n;
  return flight;
}
