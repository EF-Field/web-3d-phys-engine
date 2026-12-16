import type { PropInput, PropOutput } from './protocol';
import { PropSimulation } from './simulation/PropSimulation';

/** Where the prop simulation runs, as the main thread sees it: one call in flight at a time. */
export interface PropBackend {
  init(): Promise<void>;
  run(input: PropInput): Promise<PropOutput>;
  dispose(): void;
}

/** The simulation on the calling thread: what tests drive, and what the worker wraps. */
export class LocalPropBackend implements PropBackend {
  private sim: PropSimulation | undefined;

  async init(): Promise<void> {
    this.sim ??= await PropSimulation.create();
  }

  get simulation(): PropSimulation {
    if (!this.sim) throw new Error('LocalPropBackend used before init');
    return this.sim;
  }

  async run(input: PropInput): Promise<PropOutput> {
    return this.simulation.run(input);
  }

  dispose(): void {
    this.sim?.free();
    this.sim = undefined;
  }
}
