// Cloudflare Worker entrypoint for serving the built web client and streaming
// encrypted/static assets from a private S3-compatible object store.

export interface AssetsFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface WorkerContext {
  waitUntil(promise: Promise<unknown>): void;
}

export interface Env {
  ASSETS: AssetsFetcher;
  S3_ENDPOINT: string;
  S3_REGION: string;
  S3_BUCKET: string;
  S3_ACCESS_KEY_ID: string;
  S3_SECRET_ACCESS_KEY: string;
}

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const SIGNED_HEADERS = 'host;x-amz-content-sha256;x-amz-date';

const ISOLATION_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ['Cross-Origin-Opener-Policy', 'same-origin'],
  ['Cross-Origin-Embedder-Policy', 'require-corp'],
  ['Cross-Origin-Resource-Policy', 'same-origin'],
  ['X-Content-Type-Options', 'nosniff'],
];

const ASSET_PREFIXES: ReadonlyArray<readonly [prefix: string, s3Prefix: string]> = [
  ['/assets/hgrp/', 'hgrp/'],
  ['/assets/polyhaven/', 'polyhaven/'],
];

const encoder = new TextEncoder();

function applyIsolationHeaders(headers: Headers): Headers {
  for (const [name, value] of ISOLATION_HEADERS) {
    headers.set(name, value);
  }
  return headers;
}

function contentTypeForKey(key: string, fallback: string | null): string {
  const lower = key.toLowerCase();
  if (lower.endsWith('.bin')) return 'application/octet-stream';
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
  if (lower.endsWith('.gltf')) return 'model/gltf+json';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  return fallback || 'application/octet-stream';
}

function encodeS3Path(value: string): string {
  return value
    .split('/')
    .map((seg) =>
      encodeURIComponent(seg).replace(
        /[!'()*]/g,
        (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join('/');
}

function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = '';
  for (let i = 0; i < view.length; i++) {
    out += view[i].toString(16).padStart(2, '0');
  }
  return out;
}

async function hmacSha256(key: Uint8Array | string, data: string): Promise<Uint8Array> {
  const rawKey = typeof key === 'string' ? encoder.encode(key) : key;
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    rawKey,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(data)));
}

async function sha256Hex(data: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', encoder.encode(data)));
}

/** Resolve `/assets/{hgrp,polyhaven}/<rest>` to a validated S3 object key, or `null` / `'invalid'`. */
export function resolveAssetObjectKey(pathname: string): string | 'invalid' | null {
  for (const [urlPrefix, s3Prefix] of ASSET_PREFIXES) {
    if (!pathname.startsWith(urlPrefix)) continue;
    const rawRest = pathname.slice(urlPrefix.length);
    if (!rawRest) return 'invalid';
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawRest);
    } catch {
      return 'invalid';
    }
    if (decoded.startsWith('/') || decoded.endsWith('/') || decoded.includes('//')) {
      return 'invalid';
    }
    if (!/^[A-Za-z0-9._/-]+$/.test(decoded)) {
      return 'invalid';
    }
    const segments = decoded.split('/');
    if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
      return 'invalid';
    }
    return `${s3Prefix}${decoded}`;
  }
  return null;
}

export async function signS3ObjectRequest(
  env: Pick<
    Env,
    'S3_ENDPOINT' | 'S3_REGION' | 'S3_BUCKET' | 'S3_ACCESS_KEY_ID' | 'S3_SECRET_ACCESS_KEY'
  >,
  method: 'GET' | 'HEAD',
  objectKey: string,
  now: Date = new Date(),
): Promise<{ url: string; headers: Headers }> {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const canonicalUri = `/${encodeS3Path(env.S3_BUCKET)}/${encodeS3Path(objectKey)}`;
  const canonicalHeaders =
    `host:${env.S3_ENDPOINT}\n` +
    `x-amz-content-sha256:${EMPTY_SHA256}\n` +
    `x-amz-date:${amzDate}\n`;

  const canonicalRequest = [
    method,
    canonicalUri,
    '',
    canonicalHeaders,
    SIGNED_HEADERS,
    EMPTY_SHA256,
  ].join('\n');

  const scope = `${dateStamp}/${env.S3_REGION}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256Hex(canonicalRequest)].join(
    '\n',
  );

  let signingKey = await hmacSha256(`AWS4${env.S3_SECRET_ACCESS_KEY}`, dateStamp);
  signingKey = await hmacSha256(signingKey, env.S3_REGION);
  signingKey = await hmacSha256(signingKey, 's3');
  signingKey = await hmacSha256(signingKey, 'aws4_request');

  const signature = toHex(await hmacSha256(signingKey, stringToSign));
  const authorization =
    `AWS4-HMAC-SHA256 Credential=${env.S3_ACCESS_KEY_ID}/${scope}, ` +
    `SignedHeaders=${SIGNED_HEADERS}, Signature=${signature}`;

  const headers = new Headers({
    'x-amz-content-sha256': EMPTY_SHA256,
    'x-amz-date': amzDate,
    Authorization: authorization,
  });

  return {
    url: `https://${env.S3_ENDPOINT}${canonicalUri}`,
    headers,
  };
}

function getEdgeCache(hostname: string): Cache | null {
  // Cloudflare Cache API is a no-op on `*.workers.dev`; only engage on custom domains
  if (hostname.endsWith('.workers.dev')) return null;
  const cacheStorage = (globalThis as { caches?: { default?: Cache } }).caches;
  return cacheStorage?.default ?? null;
}

const TRANSIENT_UPSTREAM_STATUSES = new Set([500, 502, 503, 504]);

async function fetchUpstreamWithRetry(
  env: Pick<
    Env,
    'S3_ENDPOINT' | 'S3_REGION' | 'S3_BUCKET' | 'S3_ACCESS_KEY_ID' | 'S3_SECRET_ACCESS_KEY'
  >,
  method: 'GET' | 'HEAD',
  objectKey: string,
  fetchFn: typeof fetch,
  maxRetries = 2,
): Promise<Response | null> {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const signed = await signS3ObjectRequest(env, method, objectKey);
    try {
      const response = await fetchFn(signed.url, {
        method,
        headers: signed.headers,
      });
      if (!TRANSIENT_UPSTREAM_STATUSES.has(response.status) || attempt === maxRetries) {
        return response;
      }
      await response.body?.cancel();
    } catch (error) {
      if (attempt === maxRetries) {
        console.error(`[worker] Upstream storage fetch error key=${objectKey}`, error);
        return null;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
  }
  return null;
}

export async function handleWorkerRequest(
  request: Request,
  env: Env,
  ctx: WorkerContext,
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  const url = new URL(request.url);
  const objectKey = resolveAssetObjectKey(url.pathname);

  if (objectKey === 'invalid') {
    return new Response('Bad Request', {
      status: 400,
      headers: applyIsolationHeaders(new Headers({ 'Content-Type': 'text/plain; charset=utf-8' })),
    });
  }

  if (objectKey === null) {
    const assetRequest =
      url.pathname === '/' || url.pathname === '/index.html'
        ? new Request(new URL('/hgrp.html', url).href, request)
        : request;
    const assetResponse = await env.ASSETS.fetch(assetRequest);
    const headers = applyIsolationHeaders(new Headers(assetResponse.headers));
    return new Response(assetResponse.body, {
      status: assetResponse.status,
      statusText: assetResponse.statusText,
      headers,
    });
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', {
      status: 405,
      headers: applyIsolationHeaders(
        new Headers({ Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' }),
      ),
    });
  }

  if (
    !env.S3_ENDPOINT ||
    !env.S3_REGION ||
    !env.S3_BUCKET ||
    !env.S3_ACCESS_KEY_ID ||
    !env.S3_SECRET_ACCESS_KEY
  ) {
    console.error('[worker] Missing S3 storage configuration bindings');
    return new Response('Service Unavailable', {
      status: 503,
      headers: applyIsolationHeaders(new Headers({ 'Content-Type': 'text/plain; charset=utf-8' })),
    });
  }

  const edgeCache = getEdgeCache(url.hostname);
  const cacheKey =
    edgeCache && request.method === 'GET' ? new Request(url.href, { method: 'GET' }) : null;
  if (edgeCache && cacheKey) {
    const cached = await edgeCache.match(cacheKey);
    if (cached) return cached;
  }

  const upstream = await fetchUpstreamWithRetry(env, request.method, objectKey, fetchFn);

  if (!upstream) {
    return new Response('Bad Gateway', {
      status: 502,
      headers: applyIsolationHeaders(new Headers({ 'Content-Type': 'text/plain; charset=utf-8' })),
    });
  }

  if (upstream.status === 404) {
    await upstream.body?.cancel();
    return new Response('Not Found', {
      status: 404,
      headers: applyIsolationHeaders(new Headers({ 'Content-Type': 'text/plain; charset=utf-8' })),
    });
  }

  if (!upstream.ok) {
    console.error(`[worker] Upstream storage error status=${upstream.status} key=${objectKey}`);
    await upstream.body?.cancel();
    return new Response('Bad Gateway', {
      status: 502,
      headers: applyIsolationHeaders(new Headers({ 'Content-Type': 'text/plain; charset=utf-8' })),
    });
  }

  const headers = new Headers();
  headers.set('Content-Type', contentTypeForKey(objectKey, upstream.headers.get('Content-Type')));
  const contentLength = upstream.headers.get('Content-Length');
  if (contentLength) headers.set('Content-Length', contentLength);
  const etag = upstream.headers.get('ETag');
  if (etag) headers.set('ETag', etag);
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  applyIsolationHeaders(headers);

  const response = new Response(request.method === 'HEAD' ? null : upstream.body, {
    status: 200,
    headers,
  });

  if (edgeCache && cacheKey) {
    ctx.waitUntil(edgeCache.put(cacheKey, response.clone()));
  }

  return response;
}

export default {
  fetch(request: Request, env: Env, ctx: WorkerContext): Promise<Response> {
    return handleWorkerRequest(request, env, ctx);
  },
};
