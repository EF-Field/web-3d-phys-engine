import { describe, expect, it } from 'vitest';
import { fetchBytes, meterDownloads } from '../download';

describe('fetchBytes', () => {
  it('holds back what is asked for beyond its requests at once, and loses none of it', async () => {
    let open = 0;
    let most = 0;
    const fetchFn = (async (url: string) => {
      most = Math.max(most, ++open);
      await new Promise((resolve) => setTimeout(resolve));
      open--;
      // A failed one gives its turn on too
      return url === '7' ? new Response(null, { status: 404 }) : new Response(url);
    }) as typeof fetch;
    const results = await Promise.allSettled(
      Array.from({ length: 2000 }, (_, k) => fetchBytes(String(k), undefined, fetchFn)),
    );
    expect(most).toBe(256);
    expect(results.filter(({ status }) => status === 'rejected')).toHaveLength(1);
    const last = results[1999] as PromiseFulfilledResult<Uint8Array>;
    expect(new TextDecoder().decode(last.value)).toBe('1999');
  });
});

describe('meterDownloads', () => {
  const respond = (async (url: string) =>
    url === 'missing' ? new Response(null, { status: 404 }) : new Response(url)) as typeof fetch;

  it('counts the downloads that start while it is open, a failed one as nothing', async () => {
    await fetchBytes('before', undefined, respond);
    const seen: number[] = [];
    const meter = meterDownloads(() => seen.push(meter.active));
    const reads = [
      fetchBytes('four', undefined, respond),
      fetchBytes('missing', undefined, respond).catch(() => undefined),
    ];
    // Under way as soon as they are asked for
    expect(seen).toEqual([1, 2]);
    await Promise.all(reads);
    expect(meter.active).toBe(0);
    expect(meter.progress()).toEqual({ loaded: 4, total: 4, files: 2, filesDone: 2 });
    meter.close();
    await fetchBytes('after', undefined, respond);
    expect(meter.progress().files).toBe(2);
  });
});
