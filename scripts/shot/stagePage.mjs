// A character stage's page kept open between sheets: characters, clothes, clips and cameras change
// on it through its automation API (packages/web-client/src/stages/automation.ts), and it loads
// again only for what it cannot take up as it runs: changed source, or a changed file it keeps.

const ATTEMPTS = 3;
const ANSWER_TIMEOUT = 150_000;
// To the dev server at once: a connection for each of hundreds of files overruns its backlog, and
// it refuses everyone's
const CONNECTIONS = 6;

// Of --query, what is of the stage and stays through a change of characters. A page is opened with
// these and serves every sheet that asks for the same; any other parameter gets a page of its own.
const STAGE_PARAMS = new Set([
  'look',
  'hdri',
  'scenery',
  'sceneryVariant',
  'page',
  'scale',
  'refined',
  'weave',
  'maxpotential',
  'weather',
  'clock',
  // Which workbench draws over the stage: the desktop one, or a phone's (--ui)
  'layout',
]);

/** The page can no longer be trusted to show what is asked; a fresh one can. */
export class PageSpent extends Error {}

const identityOf = ({ file, path, mtime }) => `${file}=${path}@${mtime}`;

/** Which page a request is drawn on. `lasting`: the page can serve other requests after it. */
export function pageOf(options) {
  const query = new URLSearchParams(options.query ?? '');
  query.sort();
  const lasting = [...query.keys()].every((name) => STAGE_PARAMS.has(name));
  const url = new URL('/', options.url);
  for (const [name, value] of query) url.searchParams.set(name, value);
  url.searchParams.set('stage', options.stage);
  // The interface is drawn only for the pictures that ask for it (--ui)
  url.searchParams.set('ui', options.ui ? '1' : '0');
  // Frames only when a request asks for them: no live game loop between shots (automation.ts)
  url.searchParams.set('still', '1');
  // Time-driven effects hold still, or no two pictures agree
  if (!url.searchParams.has('clock')) url.searchParams.set('clock', '0');
  // A lasting page opens with nobody on stage: who comes on is each sheet's own
  const own = lasting ? { char: '' } : characterParams(options);
  for (const [name, value] of Object.entries(own)) url.searchParams.set(name, value);
  return { url: url.href, lasting };
}

function characterParams({ char, wear, clip, t, lift = '0' }) {
  return Object.fromEntries(
    Object.entries({ char, wear, clip, t, lift }).filter(([, value]) => value !== undefined),
  );
}

const isManifest = (url) => /^\/assets\/[^/]+\/index\.json$/.test(url.pathname);

// Where a set's manifest has each file, by path; its sizes only feed the loading progress
function readManifest(text) {
  const { files, clipIndexes = {} } = JSON.parse(text);
  return new Map([
    ...Object.entries(files).map(([path, location]) => [path, JSON.stringify(location)]),
    ...Object.entries(clipIndexes).map(([folder, index]) => [
      `${folder}/clips/index.json`,
      JSON.stringify(index),
    ]),
  ]);
}

function changedPaths(before, now) {
  const changed = [...now].filter(([path, at]) => before.get(path) !== at).map(([path]) => path);
  return [...changed, ...[...before.keys()].filter((path) => !now.has(path))];
}

// Files a page has been seen to read again once the stage was empty: it keeps no copy of them.
// What a page keeps is the engine's doing, so one page's word holds for all.
const released = new Set();

export class StagePage {
  // The page runs older source than the server has
  outdated = false;
  #context;
  #page;
  #url;
  #lasting;
  // What is on stage, as a string; undefined when the next sheet has to start from an empty stage
  #state;
  // Why the page must load again before it draws another sheet
  #spent;
  #whenSpent;
  #navigations = 0;
  // Errors the page logged: while it opened, and since the stage was last emptied
  #openProblems = new Set();
  #problems = new Set();
  // The asset files read, by URL: the version, and the load of the stage that read it last
  #assets = new Map();
  // The sets' manifests as the page read them when it opened, by URL, and as they are now
  #manifests = new Map();
  #manifestsNow = new Map();
  #load = 0;
  #swaps = [];
  #swapsRead = new Set();

  static async open(browser, { url, lasting }, size, swaps = []) {
    for (let attempt = 1; ; attempt++) {
      const stage = new StagePage(url, lasting);
      try {
        await stage.#open(browser, size, swaps);
        return stage;
      } catch (error) {
        await stage.close();
        if (!(error instanceof PageSpent)) throw error;
        if (attempt === ATTEMPTS) {
          throw new Error(`the page could not be opened in ${ATTEMPTS} tries: ${error.message}`);
        }
      }
    }
  }

  constructor(url, lasting) {
    this.#url = url;
    this.#lasting = lasting;
    this.#whenSpent = Promise.withResolvers();
    // Nobody may be waiting when it happens
    this.#whenSpent.promise.catch(() => undefined);
  }

  #spend(reason) {
    this.#spent ??= reason;
    this.#whenSpent.reject(new PageSpent(reason));
  }

  async #open(browser, size, swaps) {
    this.#context = await browser.newContext({
      viewport: { width: size[0], height: size[1] },
      deviceScaleFactor: 1,
    });
    const page = await this.#context.newPage();
    this.#page = page;
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame() && ++this.#navigations > 1) this.#spend('the page reloaded');
    });
    page.on('crash', () => this.#spend('the page crashed'));
    page.on('console', (message) => {
      if (message.type() === 'error') this.#problem(message.text());
    });
    page.on('pageerror', (error) => this.#problem(error.message));
    page.on('response', (response) => this.#noteAsset(response));
    await this.#holdReloads();
    // Taken in the page: the browser's tools do not keep a response of a manifest's size
    await page.addInitScript(() => {
      window.shotManifests = [];
      // A first visit opens the site's notice over the workbench, which would be most of a
      // picture of the interface: the browser has seen it before (ui/store.ts, WuwaApp.tsx)
      if (new URLSearchParams(location.search).get('ui') === '1') {
        try {
          localStorage.setItem('hgrp.notice-acknowledged.v1', '1');
          localStorage.setItem('wuwa.notice-acknowledged.v1', '1');
        } catch {
          // storage unavailable: the notice shows over the picture
        }
      }
      const { fetch } = window;
      window.fetch = async (...request) => {
        const response = await fetch(...request);
        if (/^\/assets\/[^/]+\/index\.json$/.test(new URL(response.url).pathname)) {
          window.shotManifests.push([response.url, response.clone().text()]);
        }
        return response;
      };
    });
    if (swaps.length) await this.#route(swaps);

    await page.goto(this.#url);
    const ready = page
      .waitForFunction(
        () => ['1', 'error'].includes(document.documentElement.dataset.stageReady),
        null,
        { timeout: ANSWER_TIMEOUT },
      )
      .then(() => page.evaluate(() => ({ ...document.documentElement.dataset })))
      .catch((error) => {
        if (error.name !== 'TimeoutError') throw error;
        throw new Error(['the stage never got ready', ...this.problems()].join('\n  '));
      });
    // Source saved while the page loads may be in it by halves
    const { stageReady, stageError } = await Promise.race([ready, this.#whenSpent.promise]);
    if (stageReady === 'error') throw new Error(stageError);
    const manifests = await page.evaluate(() =>
      Promise.all(window.shotManifests.splice(0).map(async ([url, text]) => [url, await text])),
    );
    for (const [url, text] of manifests) this.#manifests.set(url, readManifest(text));
    this.#openProblems = this.#problems;
    this.#problems = new Set();
  }

  // The dev server's word that source changed would reload the page at once, in the middle of a
  // sheet or with nobody looking: it is kept from the page, which loads again when next needed.
  async #holdReloads() {
    await this.#page.routeWebSocket(/.*/, (socket) => {
      const server = socket.connectToServer();
      server.onMessage((message) => {
        let data;
        try {
          data = JSON.parse(String(message));
        } catch {
          return socket.send(message);
        }
        if (data.type === 'full-reload') return this.#sourceChanged();
        if (data.type !== 'update') return socket.send(message);
        // Components and styles draw the overlays, which no picture shows
        const overlay = ({ acceptedPath }) => /\.(tsx|css)(\?|$)/.test(acceptedPath);
        if (!data.updates.every(overlay)) this.#sourceChanged();
      });
    });
  }

  #sourceChanged() {
    this.outdated = true;
    this.#spend('source changed');
  }

  #problem(text) {
    this.#problems.add(text.slice(0, 500));
    if (/device (was |is )?lost/i.test(text)) this.#spend('the GPU device was lost');
  }

  #noteAsset(response) {
    const url = new URL(response.url());
    if (!url.pathname.startsWith('/assets/') || isManifest(url)) return;
    const known = this.#assets.get(url.href);
    if (known && known.load !== this.#load) released.add(url.href);
    // A trial file's version is in the state's name; here it is one the server never has
    const version = this.#swapFor(url) ? 'trial' : response.headers().etag;
    this.#assets.set(url.href, { version, load: this.#load });
  }

  #swapFor(url) {
    const path = decodeURIComponent(url.pathname);
    return this.#swaps.find(({ file }) => path.endsWith(`/${file}`));
  }

  async #route(swaps) {
    await this.#page.unrouteAll();
    this.#swaps = swaps;
    this.#swapsRead.clear();
    if (!swaps.length) return;
    await this.#page.route(
      (url) => this.#swapFor(url) !== undefined,
      (route) => {
        const { file, path } = this.#swapFor(new URL(route.request().url()));
        this.#swapsRead.add(file);
        return route.fulfill({ path });
      },
    );
  }

  /** Compares what the page read with what the server has now: false when it must load again. */
  async refresh() {
    if (this.#spent) return false;
    const files = [...this.#assets];
    const compare = async () => {
      for (let file = files.pop(); file; file = files.pop()) {
        const [href, { version }] = file;
        if (version === 'trial') continue;
        const response = await fetch(href, { method: 'HEAD' });
        if ((response.headers.get('etag') ?? undefined) === version) continue;
        this.#state = undefined;
        if (released.has(href)) this.#assets.delete(href);
        else this.#spend(`${href} changed`);
      }
    };
    await Promise.all(Array.from({ length: CONNECTIONS }, compare));
    if (this.#spent) return false;
    // Listing a whole set takes the server a second: show() waits for it, the characters loading
    // meanwhile
    for (const href of this.#manifests.keys()) {
      const now = fetch(href).then(async (response) => readManifest(await response.text()));
      now.catch(() => undefined);
      this.#manifestsNow.set(href, now);
    }
    return true;
  }

  // The page knows the files its set had when it opened. Other characters' files come and go all
  // the time; those of what is on stage must be as listed.
  async #checkManifests({ char = '', wear = '' }) {
    // The folders read from, by what describes their content; textures lie below them
    const folders = [...this.#assets]
      .filter(([, { load }]) => load === this.#load)
      .map(([href]) => decodeURIComponent(new URL(href).pathname))
      .filter((path) => /\.(json|glb)$/.test(path) && !path.endsWith('/index.json'))
      .map((path) => path.split('/').slice(3, -1).join('/'));
    const read = new Set(folders.filter(Boolean));
    const named = new Set([
      ...char.split(','),
      ...wear.split(',').map((item) => item.split('/')[0]),
    ]);
    for (const [href, reading] of this.#manifestsNow) {
      const uses = (path) => {
        const parts = path.split('/').slice(0, -1);
        return parts.some(
          (part, depth) => named.has(part) || read.has(parts.slice(0, depth + 1).join('/')),
        );
      };
      const changed = changedPaths(this.#manifests.get(href), await reading).find(uses);
      if (changed) this.#spend(`${changed} is new, gone or elsewhere`);
    }
    this.#manifestsNow.clear();
    if (this.#spent) throw new PageSpent(this.#spent);
  }

  /** Why the page must load again before another sheet; undefined while it can serve one. */
  get spent() {
    return this.#spent ?? (this.#lasting ? undefined : "its query is one sheet's own");
  }

  problems() {
    return [...new Set([...this.#openProblems, ...this.#problems])];
  }

  /**
   * Puts the characters of `options` on stage as a page just opened would show them, with `swaps`
   * read in place of the files they name. Throws PageSpent when that takes a page opened with them.
   */
  async show(options, size, swaps) {
    const viewport = this.#page.viewportSize();
    if (viewport.width !== size[0] || viewport.height !== size[1]) {
      await this.#page.setViewportSize({ width: size[0], height: size[1] });
    }
    const request = characterParams(options);
    const state = JSON.stringify([request, swaps.map(identityOf)]);
    try {
      if (this.#lasting && state !== this.#state) {
        await this.#restage(request, swaps);
        this.#state = state;
      }
    } finally {
      // Ahead of an error: what the page did not know of may be its cause
      await this.#checkManifests(options);
    }
    const unread = swaps.filter(({ file }) => !this.#swapsRead.has(file));
    if (unread.length) {
      throw new PageSpent(`the page never read ${unread.map(({ file }) => file).join(', ')}`);
    }
  }

  async #restage(request, swaps) {
    this.#state = undefined;
    // Off stage everything of a character is let go of, so nothing of the sheet before is left
    await this.#apply({ char: '' });
    if (swaps.map(identityOf).join() !== this.#swaps.map(identityOf).join()) {
      await this.#route(swaps);
    }
    this.#load++;
    this.#problems.clear();
    await this.#apply(request);
  }

  /**
   * Makes sure no trial file is left in a later sheet, after one drawn with them: a file never
   * seen released is tried once, by the same characters without it.
   */
  async settle(options) {
    const trials = () =>
      [...this.#assets].filter(([href, { version }]) => version === 'trial' && !released.has(href));
    if (this.#spent || !this.#lasting || !trials().length) return;
    await this.#restage(characterParams(options), []);
    if (trials().length) this.#spend('it holds a trial file');
  }

  /** The picture a query asks for, at `quality`, the rest of the stage as it is, and its camera. */
  async shoot(query, quality, ui) {
    if (ui) return this.#shootPage(query);
    return this.#ask(
      async ({ search, quality }) => {
        const { stage } = window;
        await stage.apply(stage.parse(search));
        const png = await stage.capture({
          background: { kind: 'scene' },
          keepBackdrop: true,
          ...(quality && { quality }),
        });
        const bytes = new Uint8Array(await png.arrayBuffer());
        let binary = '';
        for (let at = 0; at < bytes.length; at += 0x8000) {
          binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
        }
        return { png: btoa(binary), camera: stage.camera() };
      },
      { search: query, quality },
    );
  }

  // The page as a browser draws it, the interface over the picture. The stage can only picture
  // itself, so this one is the browser's own screenshot, taken once React has drawn the request.
  async #shootPage(query) {
    await this.#ask(({ search }) => window.stage.apply(window.stage.parse(search)), {
      search: query,
    });
    await this.#page.evaluate(
      () => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))),
    );
    const png = await this.#page.screenshot({ type: 'png' });
    const camera = await this.#ask(() => window.stage.camera());
    return { png: png.toString('base64'), camera };
  }

  catalog() {
    return this.#ask(() => window.stage.catalog());
  }

  #apply(params) {
    return this.#ask(
      (search) => window.stage.apply(window.stage.parse(search)),
      new URLSearchParams(params).toString(),
    );
  }

  async #ask(work, argument) {
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const reason = `the page gave no answer in ${ANSWER_TIMEOUT / 1000} s`;
        this.#spend(reason);
        reject(new Error([reason, ...this.problems()].join('\n  ')));
      }, ANSWER_TIMEOUT);
    });
    try {
      return await Promise.race([this.#page.evaluate(work, argument), late]);
    } catch (error) {
      // What a request that failed left on stage is nobody's
      this.#state = undefined;
      if (this.#navigations > 1 || this.#page.isClosed()) throw new PageSpent(error.message);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Stops the page's frames: a page nobody draws with costs no CPU or GPU time. */
  async pause() {
    await this.#page.evaluate(() => window.game.getGameLoop().stop());
  }

  async resume() {
    await this.#page.evaluate(() => window.game.getGameLoop().start());
  }

  async close() {
    await this.#context?.close().catch(() => undefined);
  }
}
