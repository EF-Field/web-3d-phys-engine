// How a client reaches the process that draws (server.mjs): starting it when there is none, or
// when the one there runs other code than this checkout's.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HOST = '127.0.0.1';
// One for the machine, every checkout's clients included: a port is taken by one process only
export const PORT = 5178;
// A web page cannot send it to another origin unasked
export const TOKEN_HEADER = 'x-shot-client';
export const LOG = join(homedir(), '.cache', 'web-3d-shot', 'server.log');

const START_TIMEOUT = 20_000;
const FILES = ['server.mjs', 'stagePage.mjs', 'service.mjs'];

export async function version() {
  const hash = createHash('sha256');
  for (const file of FILES) hash.update(await readFile(new URL(file, import.meta.url)));
  return hash.digest('hex').slice(0, 12);
}

// Not fetch(): it gives up on an answer whose next line takes over five minutes, as a queue may
function send(path, body, onLine) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      { host: HOST, port: PORT, path, method: 'POST', headers: { [TOKEN_HEADER]: '1' } },
      (response) => {
        response.setEncoding('utf8');
        let text = '';
        response.on('data', (chunk) => {
          text += chunk;
          if (!onLine) return;
          const lines = text.split('\n');
          text = lines.pop();
          for (const line of lines) onLine(JSON.parse(line));
        });
        response.on('end', () => resolve(text));
        response.on('error', reject);
      },
    );
    request.on('error', reject);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

export async function runningService() {
  try {
    return JSON.parse(await send('/version'));
  } catch (error) {
    if (error.code === 'ECONNREFUSED' || error.code === 'ECONNRESET') return undefined;
    throw new Error(`port ${PORT} is taken by something else: ${error.message}`);
  }
}

export async function stopService() {
  const running = await runningService();
  if (running) await send('/stop');
  return running;
}

async function startService() {
  await mkdir(dirname(LOG), { recursive: true });
  const log = await open(LOG, 'a');
  // Of its own session, so it outlives the command that happened to need it first
  spawn(process.execPath, [fileURLToPath(new URL('server.mjs', import.meta.url))], {
    detached: true,
    stdio: ['ignore', log.fd, log.fd],
  }).unref();
  await log.close();
}

export async function ensureService() {
  const wanted = await version();
  const running = await runningService();
  if (running?.version === wanted) return;
  if (running) await stopService();
  await startService();
  const until = Date.now() + START_TIMEOUT;
  while (!(await runningService())) {
    if (Date.now() > until) throw new Error(`the drawing process did not start; see ${LOG}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Has the service do one job; `onAhead` is told how many jobs of others come first. */
export async function ask(kind, argument, onAhead) {
  let answer;
  await send(`/${kind}`, argument, (message) => {
    if ('ahead' in message) onAhead?.(message.ahead);
    else answer = message;
  });
  if (!answer) throw new Error(`the drawing process ended in the middle of it; see ${LOG}`);
  if ('error' in answer) throw new Error(answer.error);
  return answer.result;
}
