// The one process that draws every sheet (scripts/shot.mjs is its client, and starts it): a
// browser that stays open, with the stages' pages kept between sheets (stagePage.mjs). Sheets are
// drawn one at a time, in the order asked, whoever asks. Nothing is drawn in between: a page's
// frames stop with the last sheet waiting for it.
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { PageSpent, pageOf, StagePage } from './stagePage.mjs';
import { HOST, PORT, TOKEN_HEADER, version } from './service.mjs';

// Each holds a stage's device and textures; one per stage and look in use is what threads need
const MAX_PAGES = 3;

const VERSION = await version();
const log = (...words) => console.log(new Date().toISOString(), ...words);

// Tries at a sheet whose page gave out under it
const ATTEMPTS = 3;

let browser;
// Least recently used first
const pages = new Map();

async function launch() {
  const args = [
    '--enable-unsafe-webgpu',
    // No --disable-frame-rate-limit / --disable-gpu-vsync: the pages advance their own frames
    // (still=1), and while one is still opening the live loop spins at whatever rate the browser
    // gives it — thousands of frames a second, starving the boot. Measured: a phone layout took
    // over a minute to open with them, 2.3 s without.
    ...(process.platform === 'darwin' ? ['--use-angle=metal'] : []),
  ];
  // The installed Chrome draws on the machine's GPU; the bundled Chromium where there is none
  return chromium
    .launch({ channel: 'chrome', headless: true, args })
    .catch(() => chromium.launch({ headless: true, args }));
}

async function openBrowser() {
  if (browser?.isConnected()) return browser;
  pages.clear();
  browser = await launch();
  log('browser started');
  return browser;
}

async function drop(url) {
  const page = pages.get(url);
  pages.delete(url);
  await page?.close();
}

// The page that draws `options`, its frames running: the one kept for it when that is up to date
async function pageFor(options, size) {
  await openBrowser();
  const wanted = pageOf(options);
  const kept = pages.get(wanted.url);
  if (kept && (await kept.refresh())) {
    pages.delete(wanted.url);
    pages.set(wanted.url, kept);
    await kept.resume();
    return kept;
  }
  if (kept) log(`page closed, ${kept.spent}: ${wanted.url}`);
  return openPage(wanted, size);
}

async function openPage(wanted, size, swaps) {
  await drop(wanted.url);
  while (pages.size >= MAX_PAGES) await drop(pages.keys().next().value);
  const started = performance.now();
  const page = await StagePage.open(await openBrowser(), wanted, size, swaps);
  log(`page opened in ${Math.round(performance.now() - started)} ms: ${wanted.url}`);
  pages.set(wanted.url, page);
  return page;
}

// Puts a row's characters on `page`, or on a fresh one where that page cannot show them
async function showRow(page, options, size, swaps) {
  try {
    await page.show(options, size, swaps);
    return page;
  } catch (error) {
    // Rows drawn by different source are not comparable: the sheet starts over
    if (!(error instanceof PageSpent) || page.outdated) throw error;
    log(`opening again: ${error.message}`);
  }
  // What the page keeps from before is in the way: a page that starts with the trial files
  const fresh = await openPage(pageOf(options), size, swaps);
  try {
    await fresh.show(options, size, swaps);
  } catch (error) {
    // Opened for this very row: another page would do no better, unless files changed meanwhile
    if (error instanceof PageSpent && !fresh.spent) throw new Error(error.message);
    throw error;
  }
  return fresh;
}

function cameraQuery({ azimuth, elevation, distance, target }) {
  return new URLSearchParams({
    cam: [azimuth, elevation, distance, ...(target ?? [])].join(','),
  }).toString();
}

async function shootRows({ options, size, rows, framing }) {
  const problems = new Set();
  const shot = [];
  let columns;
  let page = await pageFor(options, size);
  for (const { label, swaps } of rows) {
    page = await showRow(page, options, size, swaps);
    const pictures = [];
    for (const [index, { query, camera }] of framing.entries()) {
      // A model that differs would be framed differently: later rows keep the first one's camera
      const pose = columns?.[index].camera ?? camera;
      pictures.push(
        await page.shoot(pose ? cameraQuery(pose) : query, options.quality, options.ui),
      );
    }
    columns ??= pictures.map(({ camera }, index) => ({ view: framing[index].view, camera }));
    shot.push({ label, swaps, pictures: pictures.map(({ png }) => png) });
    for (const problem of page.problems()) problems.add(problem);
  }
  await page.settle(options).catch(() => drop(pageOf(options).url));
  return { shot, columns, problems: [...problems] };
}

async function shootRowsAgain(job) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await shootRows(job);
    } catch (error) {
      if (!(error instanceof PageSpent)) throw error;
      await drop(pageOf(job.options).url);
      if (attempt === ATTEMPTS) throw error;
      log(`starting over: ${error.message}`);
    }
  }
}

async function sheet(job) {
  const { size, crop, earlier } = job;
  const { shot, columns, problems } = await shootRowsAgain(job);
  const cell = [Math.round(size[0] * crop[2]), Math.round(size[1] * crop[3])];
  const gap = 8;
  // Beside the pictures, not on them: an earlier sheet's are cut out of it to be shown again
  const caption = 28;
  const from = [size[0] * crop[0], size[1] * crop[1], size[0] * crop[2], size[1] * crop[3]];
  const all = [
    ...(earlier?.rows ?? []).map(({ label, swaps, cells }) => ({
      label,
      swaps,
      sources: cells.map((rect) => ({ png: earlier.sheet, from: rect })),
    })),
    ...shot.map(({ label, swaps, pictures }) => ({
      label,
      swaps,
      sources: pictures.map((png) => ({ png, from })),
    })),
  ];
  const rectOf = (row, column) => [
    column * (cell[0] + gap),
    caption + row * (caption + cell[1] + gap),
    ...cell,
  ];
  const picture = await drawSheet({
    cells: all.flatMap(({ label, sources }, row) =>
      sources.map((source, column) => ({
        ...source,
        to: rectOf(row, column),
        text: `${label} · ${columns[column].view}`,
      })),
    ),
    width: columns.length * (cell[0] + gap) - gap,
    height: all.length * (caption + cell[1] + gap) - gap,
  });
  return {
    sheet: picture,
    columns,
    rows: all.map(({ label, swaps }, row) => ({
      label,
      swaps,
      cells: columns.map((_, column) => rectOf(row, column)),
    })),
    problems,
  };
}

/** Lays the cells out in rows, each named in the strip above it; the sheet as base64 PNG. */
async function drawSheet({ cells, width, height }) {
  const page = await browser.newPage();
  try {
    return await page.evaluate(
      async ({ cells, width, height }) => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        context.fillStyle = '#fff';
        context.fillRect(0, 0, width, height);
        for (const { png, from, to, text } of cells) {
          const image = new Image();
          image.src = `data:image/png;base64,${png}`;
          await image.decode();
          context.drawImage(image, ...from, ...to);
          context.font = '600 18px Helvetica, Arial, sans-serif';
          context.fillStyle = '#000';
          context.fillText(text, to[0] + 4, to[1] - 8);
        }
        return canvas.toDataURL('image/png').split(',')[1];
      },
      { cells, width, height },
    );
  } finally {
    await page.close();
  }
}

async function list({ options }) {
  const size = [400, 400];
  const page = await pageFor(options, size);
  if (options.char) await page.show(options, size, []);
  return page.catalog();
}

const JOBS = { sheet, list };

const waiting = [];
let working = false;
let closing = false;

// One sheet at a time: they share the GPU, and a page shows one thing at a time
async function work() {
  if (working) return;
  working = true;
  for (let job = waiting.shift(); job; job = waiting.shift()) {
    const { kind, argument, tell, gone } = job;
    if (gone()) continue;
    for (const [index, other] of waiting.entries()) other.tell({ ahead: index + 1 });
    tell({ ahead: 0 });
    const started = performance.now();
    try {
      tell({ result: await JOBS[kind](argument) });
      log(`${kind} in ${Math.round(performance.now() - started)} ms`);
    } catch (error) {
      log(`${kind} failed: ${error.message}`);
      tell({ error: error.message });
    }
    await rest();
  }
  working = false;
  if (closing) await leave();
}

// Between sheets no page draws; one that cannot serve another sheet goes
async function rest() {
  for (const [url, page] of [...pages]) {
    if (page.spent) {
      log(`page closed, ${page.spent}: ${url}`);
      await drop(url);
    } else await page.pause().catch(() => drop(url));
  }
}

async function leave() {
  await browser?.close().catch(() => undefined);
  log('stopped');
  process.exit(0);
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const server = createServer(async (request, response) => {
  // Any page of any browser here can send requests to this port: only the client's are answered
  if (request.headers.host !== `${HOST}:${PORT}` || !request.headers[TOKEN_HEADER]) {
    response.writeHead(403).end();
    return;
  }
  if (request.url === '/version') {
    response.end(JSON.stringify({ version: VERSION, pid: process.pid }));
    return;
  }
  if (request.url === '/stop') {
    log('asked to stop');
    closing = true;
    // The port is free at once, for the process that takes over; sheets already asked for are drawn
    server.close();
    response.setHeader('Connection', 'close');
    response.end('{}');
    if (!working) await leave();
    return;
  }
  const kind = request.url.slice(1);
  if (!Object.hasOwn(JOBS, kind)) {
    response.writeHead(404).end();
    return;
  }
  const argument = await readBody(request);
  // A line of JSON for each thing told; the last one holds the result or the error
  const tell = (message) => {
    response.write(`${JSON.stringify(message)}\n`);
    if ('result' in message || 'error' in message) response.end();
  };
  waiting.push({ kind, argument, tell, gone: () => response.destroyed });
  tell({ ahead: waiting.length - 1 + Number(working) });
  void work();
});

process.on('unhandledRejection', (error) => log('unhandled:', error?.message ?? error));

server.on('error', (error) => {
  // Another client started one at the same moment: that one serves both
  if (error.code === 'EADDRINUSE') process.exit(0);
  throw error;
});
server.listen(PORT, HOST, () => log(`listening on ${HOST}:${PORT}, pid ${process.pid}`));
