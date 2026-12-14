import type { ServicePool } from '@workers/pool';
import { transfer } from 'comlink';
import type { ReactionOutput, ReactionService } from './protocol';
import type { ReactionLink } from './remote';
import { ReactionWorld } from './world';

/** The services a pool must offer to step a scene's reactions on one of its workers. */
export interface ReactionServices {
  reaction: ReactionService;
}

// The buffers of an output: they go over with it
function buffersOf(output: ReactionOutput): Transferable[] {
  const buffers: Transferable[] = [
    output.air.changed.buffer,
    output.air.deposited.buffer,
    output.air.unmet.buffer,
    output.air.watched.buffer,
  ];
  for (const field of output.fields) buffers.push(field.rows.buffer, field.calls.buffer);
  return buffers;
}

/** A scene's reactions as a worker serves them: a world of its own for whoever opens it. */
export function createReactionService(): ReactionService {
  const world = new ReactionWorld();
  return {
    async run(input) {
      const output = world.run(input);
      return transfer(output, buffersOf(output));
    },
  };
}

/**
 * Opens a scene's reactions on a worker leased from the pool for them alone: they answer every
 * frame, so no shared job may queue in front of them, nor the prop simulation's.
 */
export function pooledReactions(
  workers: ServicePool<ReactionServices>,
): () => Promise<ReactionLink> {
  return async () => {
    const lease = await workers.lease('reaction');
    return {
      run: (input, buffers) => lease.api.run(transfer(input, buffers)),
      release: () => lease.release(),
    };
  };
}
