import { describe, expect, it } from 'vitest';
import { WorkerPool } from '../pool';
import { serve } from '../serve';

// A service that answers with the id of the worker it runs on
interface Services {
  where: { id(): number };
  hold: { id(): number; wait(): Promise<void> };
}

function testPool(size: number) {
  let made = 0;
  const releases: (() => void)[] = [];
  const pool = new WorkerPool<Services>(() => {
    const id = made++;
    const { port1, port2 } = new MessageChannel();
    serve<Services>(
      {
        where: async () => ({ id: () => id }),
        hold: async () => ({
          id: () => id,
          wait: () => new Promise<void>((resolve) => releases.push(resolve)),
        }),
      },
      port1,
    );
    return Object.assign(port2, {
      terminate: () => {
        port1.close();
        port2.close();
      },
    }) as unknown as Worker;
  }, size);
  return { pool, made: () => made, releaseAll: () => releases.splice(0).forEach((r) => r()) };
}

describe('WorkerPool', () => {
  it('spreads shared jobs over the workers, starting one only when the others are busy', async () => {
    const { pool, made, releaseAll } = testPool(3);
    expect(await pool.use('where', (api) => api.id())).toBe(0);
    expect(await pool.use('where', (api) => api.id())).toBe(0);
    expect(made()).toBe(1);
    const busy = [0, 1, 2].map(() => pool.use('hold', async (api) => (await api.wait(), api.id())));
    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseAll();
    expect((await Promise.all(busy)).sort()).toEqual([0, 1, 2]);
    pool.dispose();
  });

  it('keeps a leased worker out of the shared jobs, and always leaves one for them', async () => {
    const { pool } = testPool(2);
    const lease = await pool.lease('where');
    const leased = await lease.api.id();
    for (let i = 0; i < 3; i++) {
      expect(await pool.use('where', (api) => api.id())).not.toBe(leased);
    }
    await expect(pool.lease('where')).rejects.toThrow();
    lease.release();
    const again = await pool.lease('where');
    again.release();
    pool.dispose();
  });
});
