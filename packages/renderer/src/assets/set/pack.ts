// A deployment publishes an asset set as packs. A pack is one sealed blob,
//
//   codec (1 byte) · iv (16 bytes) · AES-256-CTR ciphertext of the codec's encoding of the payload
//
// with the counter running over the whole 16-byte block, and its payload is its members' bytes
// concatenated: a member is located by its byte range in the unsealed payload. The pack is
// compressed as one stream, so files read together share one dictionary (a character's clips
// repeat each other's skeleton and curves). The manifest is itself one sealed blob of one file.
// Unsealing gives back the payload exactly as the cook wrote it.

export const SEALED_HEADER_BYTES = 17;

export const PACK_CODECS = {
  stored: 0,
  zstd: 2,
} as const;

/** The deployment's key (base64 of 32 bytes), as the app is built with it. */
export function importPackKey(base64: string): Promise<CryptoKey> {
  const raw = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  if (raw.byteLength !== 32) {
    throw new Error(`[asset set] the pack key is ${raw.byteLength} bytes, expected 32`);
  }
  return crypto.subtle.importKey('raw', raw, 'AES-CTR', false, ['decrypt']);
}

// No browser decodes zstd through DecompressionStream; the decoder is wasm, loaded with the
// first pack that needs it
let zstd: Promise<{ decode(bytes: Uint8Array): Uint8Array }> | undefined;
function zstdDecoder() {
  zstd ??= import('zstddec').then(async ({ ZSTDDecoder }) => {
    const decoder = new ZSTDDecoder();
    await decoder.init();
    return decoder;
  });
  return zstd;
}

/** A sealed blob's payload. */
export async function unsealBlob(sealed: Uint8Array, key: CryptoKey): Promise<Uint8Array> {
  if (sealed.byteLength < SEALED_HEADER_BYTES) {
    throw new Error(`[asset set] a sealed blob of ${sealed.byteLength} bytes has no header`);
  }
  const codec = sealed[0];
  const counter = sealed.slice(1, SEALED_HEADER_BYTES);
  const encoded = new Uint8Array(
    await crypto.subtle.decrypt(
      { name: 'AES-CTR', counter, length: 128 },
      key,
      sealed.subarray(SEALED_HEADER_BYTES),
    ),
  );
  switch (codec) {
    case PACK_CODECS.stored:
      return encoded;
    case PACK_CODECS.zstd:
      // The frame header carries the payload's size
      return (await zstdDecoder()).decode(encoded);
    default:
      throw new Error(`[asset set] unknown pack codec ${codec}`);
  }
}

export interface PackReader {
  /** A sealed blob's payload. The blob is given away: its buffer may be transferred. */
  unseal(sealed: Uint8Array): Promise<Uint8Array>;
}

/** Loads the reader of a sealed set; a set served as loose files has none. */
export type PackReaderLoader = () => Promise<PackReader>;

/** How a build opens its set. */
export interface PackSealing {
  /** The pack key, for the built-in reader. */
  key?: string;
}

/**
 * The built-in reader for a build given the pack key: with one, sealed packs open through it;
 * without one, the set is served as loose files and there is none. A build says which reader it
 * uses in `web-client/src/app/buildPackSource.ts`, and may put a reader of its own there.
 */
export function packReaderOf({ key }: PackSealing): PackReaderLoader | undefined {
  if (!key) return undefined;
  return async () => {
    const packKey = await importPackKey(key);
    return { unseal: (sealed) => unsealBlob(sealed, packKey) };
  };
}
