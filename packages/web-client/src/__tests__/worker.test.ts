import { describe, expect, it, vi } from 'vitest';
import {
  type AssetsFetcher,
  type Env,
  type WorkerContext,
  handleWorkerRequest,
  resolveAssetObjectKey,
  signS3ObjectRequest,
} from '../../worker';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    ASSETS: {
      fetch: vi.fn(async (input: RequestInfo | URL) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        return new Response(`asset:${url}`, {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }),
    } as unknown as AssetsFetcher,
    S3_ENDPOINT: 's3.example.invalid',
    S3_REGION: 'us-east-1',
    S3_BUCKET: 'example-bucket',
    S3_ACCESS_KEY_ID: 'AKIAEXAMPLE123456',
    S3_SECRET_ACCESS_KEY: 'secret-example-key-material',
    ...overrides,
  };
}

function makeCtx(): WorkerContext {
  return {
    waitUntil: vi.fn(),
  };
}

describe('worker resolveAssetObjectKey', () => {
  it('maps hgrp and polyhaven paths to validated object keys', () => {
    expect(resolveAssetObjectKey('/assets/hgrp/index.abc123.bin')).toBe('hgrp/index.abc123.bin');
    expect(resolveAssetObjectKey('/assets/hgrp/p/boot.0123abcd.bin')).toBe(
      'hgrp/p/boot.0123abcd.bin',
    );
    expect(resolveAssetObjectKey('/assets/polyhaven/boulder_01/boulder_01_1k.gltf')).toBe(
      'polyhaven/boulder_01/boulder_01_1k.gltf',
    );
    expect(resolveAssetObjectKey('/assets/index.js')).toBeNull();
  });

  it('rejects traversal, empty suffixes, double slashes, and invalid characters', () => {
    for (const bad of [
      '/assets/hgrp/',
      '/assets/hgrp/../secret',
      '/assets/hgrp/%2e%2e/secret',
      '/assets/hgrp/p//file.bin',
      '/assets/hgrp/p/file.bin/',
      '/assets/hgrp/%E0%A4%A',
      '/assets/polyhaven/boulder%2001/a.gltf',
    ]) {
      expect(resolveAssetObjectKey(bad)).toBe('invalid');
    }
  });
});

describe('worker signS3ObjectRequest', () => {
  it('produces deterministic AWS4-HMAC-SHA256 signing headers', async () => {
    const env = makeEnv();
    const fixedDate = new Date('2026-12-11T00:00:00.000Z');
    const signed = await signS3ObjectRequest(env, 'GET', 'hgrp/p/boot.1234.bin', fixedDate);
    expect(signed.url).toBe('https://s3.example.invalid/example-bucket/hgrp/p/boot.1234.bin');
    expect(signed.headers.get('x-amz-date')).toBe('20261211T000000Z');
    expect(signed.headers.get('Authorization')).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE123456\/20261211\/us-east-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
    );
  });
});

describe('handleWorkerRequest', () => {
  it('returns 400 on encoded path traversal without calling upstream or leaking bucket info', async () => {
    const env = makeEnv();
    const upstreamFetch = vi.fn();
    const res = await handleWorkerRequest(
      new Request('https://example.workers.dev/assets/hgrp/p/..%2Fsecret.bin'),
      env,
      makeCtx(),
      upstreamFetch as unknown as typeof fetch,
    );
    expect(res.status).toBe(400);
    expect(upstreamFetch).not.toHaveBeenCalled();
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
    expect(await res.text()).toBe('Bad Request');
  });

  it('returns 405 on unsupported methods', async () => {
    const res = await handleWorkerRequest(
      new Request('https://example.workers.dev/assets/hgrp/index.bin', { method: 'POST' }),
      makeEnv(),
      makeCtx(),
    );
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('GET, HEAD');
  });

  it('returns 503 when S3 bindings are missing', async () => {
    const res = await handleWorkerRequest(
      new Request('https://example.workers.dev/assets/hgrp/index.bin'),
      makeEnv({ S3_SECRET_ACCESS_KEY: '' }),
      makeCtx(),
    );
    expect(res.status).toBe(503);
  });

  it('redacts upstream 404 and 403/5xx XML bodies', async () => {
    const fetch404 = vi.fn(
      async () =>
        new Response(
          '<Error><Code>NoSuchKey</Code><BucketName>example-bucket</BucketName></Error>',
          { status: 404 },
        ),
    );
    const res404 = await handleWorkerRequest(
      new Request('https://example.workers.dev/assets/hgrp/missing.bin'),
      makeEnv(),
      makeCtx(),
      fetch404 as unknown as typeof fetch,
    );
    expect(res404.status).toBe(404);
    expect(await res404.text()).toBe('Not Found');

    const fetch403 = vi.fn(
      async () => new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 }),
    );
    const res403 = await handleWorkerRequest(
      new Request('https://example.workers.dev/assets/hgrp/secret.bin'),
      makeEnv(),
      makeCtx(),
      fetch403 as unknown as typeof fetch,
    );
    expect(res403.status).toBe(502);
    expect(await res403.text()).toBe('Bad Gateway');
  });

  it('retries transient upstream 503 errors and returns 200 on recovery', async () => {
    const payload = new Uint8Array([9, 8, 7]);
    const upstreamFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(payload, {
          status: 200,
          headers: { 'Content-Length': String(payload.byteLength) },
        }),
      );

    const res = await handleWorkerRequest(
      new Request('https://example.workers.dev/assets/hgrp/index.abc.bin'),
      makeEnv(),
      makeCtx(),
      upstreamFetch as unknown as typeof fetch,
    );
    expect(upstreamFetch).toHaveBeenCalledTimes(2);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(payload);
  });

  it('streams asset bytes with immutable cache and COOP/COEP headers', async () => {
    const payload = new Uint8Array([2, 1, 2, 3, 4]);
    const upstreamFetch = vi.fn(
      async () =>
        new Response(payload, {
          status: 200,
          headers: { 'Content-Length': String(payload.byteLength), ETag: '"etag-1"' },
        }),
    );

    const res = await handleWorkerRequest(
      new Request('https://example.workers.dev/assets/hgrp/p/boot.abcd.bin'),
      makeEnv(),
      makeCtx(),
      upstreamFetch as unknown as typeof fetch,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(res.headers.get('Content-Length')).toBe('5');
    expect(res.headers.get('ETag')).toBe('"etag-1"');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(res.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
    expect(res.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    expect(res.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(payload);
  });

  it('serves / via ASSETS /hgrp.html with isolation headers', async () => {
    const env = makeEnv();
    const res = await handleWorkerRequest(
      new Request('https://example.workers.dev/'),
      env,
      makeCtx(),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
    expect(res.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    expect(await res.text()).toContain('/hgrp.html');
  });
});
