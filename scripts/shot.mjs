// Pictures of a character stage for checking a change by eye: one sheet of every angle asked
// for, one row per version of the assets, drawn by the running dev server's page through its
// automation API (packages/web-client/src/stages/automation.ts). What draws is a process every
// call on the machine shares, which keeps its browser and pages open (shot/server.mjs); this is
// its client. Run `pnpm shot --help`.
import { readFile, stat, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ask, ensureService, LOG, runningService, stopService } from './shot/service.mjs';

const HELP = `pnpm shot --char <name> [options]

What is shown
  --stage hgrp|wuwa      the stage (hgrp)
  --char <a[,b]>         characters on stage
  --wear <item[,item]>   what they wear from the wardrobe, or none
  --clip <name|n>        the clip played
  --t <seconds>          where it is held (0)
  --lift <units>         the floor drawn this much lower, so it hides no sole (try 0.1)
  --query <a=b&c=d>      further parameters of the stage's URL (look, hdri, weather, ...)

How it is framed
  --part <part>          a body part, framed where the pose has it; the character's own left
                         and right. Without it, the whole body
  --views <a[,b]>        front, three-quarter, side, back, top (front)
  --cam <az,el,dist[,x,y,z]>  one explicit camera instead of --part and --views
  --size <w>x<h>         pixels of each picture (800x800)
  --crop <x,y,w,h>       keep this share of each picture, 0..1 from its top left
  --ui                   the page as the browser draws it, interface over the picture, instead
                         of the picture alone (a phone's: --query layout=mobile --size 390x844)
  --quality <level>      geometry | standard (default) | full: standard is one FXAA frame
                         without temporal AA, depth of field or exposure metering; geometry
                         also drops bloom, sharpening and screen effects; full runs the
                         interactive chain and waits for TAA to converge

What it is compared with
  --swap <file>=<path>   a second row with the asset <file> (its name, or the end of its path)
                         read from <path> instead; may be repeated, all in the one row
  --against <sheet.json> the rows of an earlier sheet first, then this one from the same cameras;
                         what is not given is taken from that sheet

  --label <text>         the name of the row drawn
  --out <sheet.png>      the sheet (shot.png); what is on it is written beside it as .json
  --list                 print what can be named (a character's clips and wardrobe with --char)
  --url <origin>         the dev server, which must be running (http://localhost:5175)

The sheets of every caller are drawn one after another in one browser, which the first call starts
and which stays open, at rest, for the next
  --status               whether it is running, and where its log is
  --stop                 close it once the sheets asked for are drawn

Exits with 1 when the page failed, a swap was never read, or a name is unknown.`;

// What of the request a sheet repeats when a later one is compared with it
const REQUEST_OPTIONS = [
  'stage',
  'char',
  'wear',
  'clip',
  't',
  'lift',
  'query',
  'part',
  'size',
  'crop',
  'quality',
  'ui',
];

// The capture levels of frame/capture.ts (a CLI cannot import its type)
const QUALITIES = ['geometry', 'standard', 'full'];

function fail(message) {
  throw new Error(message);
}

function readOptions() {
  const text = { type: 'string' };
  const { values } = parseArgs({
    options: {
      ...Object.fromEntries(REQUEST_OPTIONS.map((name) => [name, text])),
      views: text,
      cam: text,
      quality: text,
      against: text,
      label: text,
      out: { ...text, default: 'shot.png' },
      url: { ...text, default: 'http://localhost:5175' },
      swap: { ...text, multiple: true, default: [] },
      list: { type: 'boolean', default: false },
      status: { type: 'boolean', default: false },
      stop: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
      // No default: left out, a sheet compared with another keeps the earlier one's
      ui: { type: 'boolean' },
    },
  });
  return values;
}

function numbers(raw, count, name) {
  const values = raw.split(/[x,]/).map(Number);
  if (values.length !== count || values.some((value) => !Number.isFinite(value))) {
    fail(`--${name} takes ${count} numbers: "${raw}"`);
  }
  return values;
}

async function readSwaps(entries) {
  return Promise.all(
    entries.map(async (entry) => {
      const at = entry.indexOf('=');
      if (at < 1) fail(`--swap is <file>=<path>: "${entry}"`);
      const path = resolve(entry.slice(at + 1));
      const found = await stat(path).catch(() => undefined);
      if (!found?.isFile()) fail(`--swap: no file ${path}`);
      return { file: entry.slice(0, at).replace(/^\//, ''), path, mtime: found.mtimeMs };
    }),
  );
}

async function readEarlier(path) {
  const record = JSON.parse(await readFile(path, 'utf8'));
  const sheet = await readFile(path.replace(/\.json$/, '.png'));
  return { record, sheet: sheet.toString('base64') };
}

// The pictures asked for: each a query of its own, or the camera an earlier sheet had
function framings(options, earlier) {
  if (earlier) {
    return earlier.record.columns.map(({ view, camera }) => ({ view, camera }));
  }
  if (options.cam) {
    return [
      { view: `cam ${options.cam}`, query: new URLSearchParams({ cam: options.cam }).toString() },
    ];
  }
  return (options.views ?? 'front')
    .split(',')
    .map((view) => view.trim())
    .filter(Boolean)
    .map((view) => ({
      view,
      query: new URLSearchParams({ part: options.part ?? 'full', view }).toString(),
    }));
}

function tellQueue(ahead) {
  if (ahead > 0) console.error(`waiting for ${ahead} other sheet${ahead > 1 ? 's' : ''}`);
}

async function list(options) {
  const { characters, ...names } = await ask('list', { options }, tellQueue);
  const asked = options.char?.split(',');
  const shown = asked
    ? characters.filter(({ name, onStage }) => onStage || asked.includes(name))
    : characters.map(({ name }) => name);
  console.log(JSON.stringify({ ...names, characters: shown }, null, 1));
}

async function status() {
  const running = await runningService();
  console.log(running ? `running, pid ${running.pid}` : 'not running');
  console.log(`log: ${LOG}`);
}

async function main() {
  const given = readOptions();
  if (given.help) return console.log(HELP);
  if (given.status) return status();
  if (given.stop) {
    return console.log((await stopService()) ? 'stopping' : 'not running');
  }
  const earlier = given.against ? await readEarlier(given.against) : undefined;
  if (earlier && (given.views || given.cam || given.part || given.size || given.crop)) {
    fail('--against keeps the earlier cameras and size: no --views, --cam, --part, --size, --crop');
  }
  const options = { stage: 'hgrp', size: '800x800', ...earlier?.record.request, ...given };
  options.quality ??= 'standard';
  if (!QUALITIES.includes(options.quality)) {
    fail(`--quality takes ${QUALITIES.join(', ')}: "${options.quality}"`);
  }
  if (!options.list && !options.char) fail('--char is missing; --help tells the options');
  if (!options.list) options.t ??= '0';
  if (!/\.png$/.test(options.out)) fail('--out is a .png');
  await fetch(options.url).catch(() =>
    fail(`no dev server at ${options.url}: ask the user to start it`),
  );

  const size = numbers(options.size, 2, 'size');
  const crop = options.crop ? numbers(options.crop, 4, 'crop') : [0, 0, 1, 1];
  const swaps = await readSwaps(given.swap);
  await ensureService();
  if (options.list) return list(options);

  const swapped = { label: `swap ${swaps.map(({ file }) => basename(file)).join(', ')}`, swaps };
  let rows = swaps.length
    ? [{ label: 'current', swaps: [] }, swapped]
    : [{ label: 'current', swaps }];
  // The earlier sheet is the side to compare with, so only the new one is drawn
  if (earlier) rows = [swaps.length ? swapped : { label: 'after', swaps }];
  if (given.label) rows.at(-1).label = given.label;

  const drawn = await ask(
    'sheet',
    {
      options,
      size,
      crop,
      rows,
      framing: framings(options, earlier),
      earlier: earlier && {
        sheet: earlier.sheet,
        rows: earlier.record.rows.map((row) => ({
          ...row,
          label: row.label === 'current' ? 'before' : row.label,
        })),
      },
    },
    tellQueue,
  );

  const record = {
    request: Object.fromEntries(
      REQUEST_OPTIONS.flatMap((name) =>
        options[name] === undefined ? [] : [[name, options[name]]],
      ),
    ),
    columns: earlier ? earlier.record.columns : drawn.columns,
    rows: drawn.rows,
    problems: drawn.problems,
  };
  const out = resolve(options.out);
  await writeFile(out, Buffer.from(drawn.sheet, 'base64'));
  await writeFile(out.replace(/\.png$/, '.json'), `${JSON.stringify(record, null, 1)}\n`);
  console.log(out);
  if (drawn.problems.length) {
    console.error(`the page logged errors:\n  ${drawn.problems.join('\n  ')}`);
    process.exitCode = 1;
  }
}

await main().catch((error) => {
  // An error of the page arrives with the page's stack under it
  console.error(
    `shot: ${error.message.replace(/^page\.evaluate: (Error: )?/, '').split('\n    at ')[0]}`,
  );
  process.exitCode = 1;
});
