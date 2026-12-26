import fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { publishedFetch } from '../publishedFetch';

const page = (status = 200) =>
  new Response('<!doctype html>', {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
const file = () =>
  new Response('sealed', { headers: { 'Content-Type': 'application/octet-stream' } });
const URL_ = 'https://site.example/hgrp/1/index.0123456789abcdef.bin';

afterEach(() => vi.unstubAllGlobals());

describe('publishedFetch', () => {
  it('asks again while the host has a page or a 404 in place of the file', async () => {
    const answers = [page(), page(404), file()];
    const fetchFn = vi.fn(async () => answers.shift()!);
    vi.stubGlobal('fetch', fetchFn);
    expect(await (await publishedFetch(URL_, undefined, [0, 0, 0])).text()).toBe('sealed');
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('gives up after the last wait, never handing on a page as the file', async () => {
    vi.stubGlobal('fetch', async () => page());
    await expect(publishedFetch(URL_, undefined, [0])).rejects.toThrow('not published');
    vi.stubGlobal('fetch', async () => page(404));
    expect((await publishedFetch(URL_, undefined, [0])).status).toBe(404);
  });
});

// public/sw.js as the browser runs it, over a cache held in a Map
function worker(fetchFn: () => Promise<Response>) {
  const stored = new Map<string, Response>();
  let onFetch: (event: unknown) => void = () => {};
  const self = {
    location: new URL('https://site.example/sw.js?assets=%2Fhgrp%2F1%2F'),
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      if (type === 'fetch') onFetch = listener;
    },
  };
  const caches = {
    open: async () => ({
      match: async (request: Request) => stored.get(request.url)?.clone(),
      put: async (request: Request, response: Response) => void stored.set(request.url, response),
    }),
  };
  const code = fs.readFileSync(new URL('../../../public/sw.js', import.meta.url), 'utf8');
  new Function('self', 'caches', 'fetch', code)(self, caches, fetchFn);
  const get = async () => {
    let answer: Promise<Response> | undefined;
    const pending: Promise<unknown>[] = [];
    onFetch({
      request: new Request(URL_),
      respondWith: (response: Promise<Response>) => (answer = response),
      waitUntil: (work: Promise<unknown>) => pending.push(work),
    });
    const response = await answer!;
    await Promise.all(pending);
    return response;
  };
  return { stored, get };
}

describe('sw.js', () => {
  it('keeps a file, and never a page sent in its place', async () => {
    const answers = [page(), file()];
    const { stored, get } = worker(async () => answers.shift()!);
    await get();
    expect(stored.size).toBe(0);
    await get();
    expect(await (await get()).text()).toBe('sealed');
    expect(answers).toHaveLength(0);
  });

  it('replaces a page an earlier version kept', async () => {
    const { stored, get } = worker(async () => file());
    stored.set(URL_, page());
    expect(await (await get()).text()).toBe('sealed');
    expect(await stored.get(URL_)!.text()).toBe('sealed');
  });
});
