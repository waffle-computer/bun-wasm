/** Downloads the WebAssembly files of Bun and checks that they are the ones that were published. */

/** The SHA-256 and the size are of the Wasm file, not of its compressed copy. */
export interface BunWasmFile {
  readonly url: string;
  readonly sha256: string;
  readonly bytes: number;
  /** How the build prepared the program for the kernel. */
  readonly prepared?: PreparedReceipt;
}

const SHA256 = /^[a-f0-9]{64}$/;

interface FileIdentity {
  readonly bytes: number;
  readonly sha256: string;
}

/** What `wafflify process --receipt` writes about a program that it prepared. */
export interface PreparedReceipt {
  readonly revision: number;
  readonly source: FileIdentity;
  readonly output: FileIdentity;
  readonly profile: "ordinary" | "supervised-thread";
  readonly fork: "continuation" | null;
  readonly functions: readonly (readonly [output: number, source: number, count: number])[];
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isIdentity = (value: unknown): value is FileIdentity =>
  isObject(value) && Number.isSafeInteger(value.bytes) && typeof value.sha256 === "string" && SHA256.test(value.sha256);

/** The kernel reads the rest, and compares it with the program. */
export const isPreparedReceipt = (value: unknown): value is PreparedReceipt =>
  isObject(value) && Number.isSafeInteger(value.revision) && isIdentity(value.source) && isIdentity(value.output)
  && typeof value.profile === "string" && Array.isArray(value.functions);

/** What a descriptor says about one file, or what is wrong with it. */
export function readFileDescriptor(file: unknown): BunWasmFile | string {
  if (!isObject(file) || typeof file.url !== "string" || typeof file.sha256 !== "string" || !SHA256.test(file.sha256)
    || typeof file.bytes !== "number" || !Number.isSafeInteger(file.bytes) || file.bytes < 8) {
    return "Guest descriptor requires a URL, SHA-256 hash and a valid byte count";
  }
  const parsed = { url: file.url, sha256: file.sha256, bytes: file.bytes };
  if (file.prepared === undefined) return parsed;
  return isPreparedReceipt(file.prepared) ? { ...parsed, prepared: file.prepared } : "Guest descriptor has a receipt that can't be read";
}

export class BunWasmAssetError extends Error {
  readonly code = "BUN_WASM_ASSET_INVALID";
  constructor(message: string) { super(message); this.name = "BunWasmAssetError"; }
}

/** What was published with a version of this package. The sizes and hashes are of the files before they were compressed. */
export interface PublishedPrograms {
  readonly bun: PublishedFile;
  readonly packageManager: PublishedFile;
  readonly tools: PublishedFile;
}
export type PublishedFile = Required<BunWasmFile>;

const COMPRESSED_SIZE_MARGIN = 64 * 1024;

type LimitedBody = {
  stream: ReadableStream<Uint8Array<ArrayBuffer>>;
  prefix: Uint8Array<ArrayBuffer>;
};

/**
 * Read only enough of a response to identify its encoding, then continue streaming it while
 * enforcing a compressed-size ceiling. The body itself is never buffered in full.
 */
async function openLimitedBody(response: Response, limit: number): Promise<LimitedBody> {
  if (!response.body) throw new BunWasmAssetError("Guest response has no body");
  const reader = response.body.getReader();
  const initial: Uint8Array<ArrayBuffer>[] = [];
  let compressedBytes = 0;
  let finished = false;

  const readChunk = async (): Promise<Uint8Array<ArrayBuffer> | null> => {
    const result = await reader.read();
    if (result.done) {
      finished = true;
      reader.releaseLock();
      return null;
    }
    compressedBytes += result.value.byteLength;
    if (compressedBytes > limit) {
      try { await reader.cancel(); } finally {
        finished = true;
        reader.releaseLock();
      }
      throw new BunWasmAssetError(`Guest response exceeds the compressed size limit of ${limit} bytes`);
    }
    return new Uint8Array(result.value);
  };

  try {
    let prefixLength = 0;
    while (prefixLength < 2) {
      const chunk = await readChunk();
      if (chunk === null) break;
      if (chunk.byteLength === 0) continue;
      initial.push(chunk);
      prefixLength += chunk.byteLength;
    }
    const prefix = new Uint8Array(Math.min(2, initial.reduce((total, chunk) => total + chunk.byteLength, 0)));
    let offset = 0;
    for (const chunk of initial) {
      const length = Math.min(chunk.byteLength, prefix.length - offset);
      if (length <= 0) break;
      prefix.set(chunk.subarray(0, length), offset);
      offset += length;
    }

    const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        for (const chunk of initial) controller.enqueue(chunk);
        if (finished) controller.close();
      },
      async pull(controller) {
        if (finished) {
          controller.close();
          return;
        }
        try {
          const chunk = await readChunk();
          if (chunk === null) controller.close();
          else controller.enqueue(chunk);
        } catch (error) {
          if (!finished) {
            try { await reader.cancel(error); } catch { /* preserve the read failure */ }
            finally {
              finished = true;
              reader.releaseLock();
            }
          }
          controller.error(error);
        }
      },
      async cancel(reason) {
        if (finished) return;
        try { await reader.cancel(reason); }
        finally {
          finished = true;
          reader.releaseLock();
        }
      },
    });
    return { stream, prefix };
  } catch (error) {
    if (!finished) {
      try { await reader.cancel(error); }
      finally {
        finished = true;
        reader.releaseLock();
      }
    }
    throw error;
  }
}

async function readLimited(stream: ReadableStream<Uint8Array<ArrayBuffer>>, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      if (result.value.byteLength === 0) continue;
      length += result.value.byteLength;
      if (length > limit) {
        await reader.cancel().catch(() => {});
        throw new BunWasmAssetError(`Guest byte count exceeds the declared size of ${limit} bytes`);
      }
      chunks.push(new Uint8Array(result.value));
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** A changed answer of the server never runs as the expected program: its bytes are compared with their hash. */
export async function loadFile(asset: BunWasmFile, fetch: (url: string) => Promise<Response>): Promise<Uint8Array<ArrayBuffer>> {
  const { url, sha256: expectedHash, bytes: expectedBytes } = asset;
  if (!SHA256.test(expectedHash) || !Number.isSafeInteger(expectedBytes) || expectedBytes < 8) {
    throw new BunWasmAssetError("Guest descriptor requires a SHA-256 hash and a valid byte count");
  }
  const response = await fetch(url);
  if (!response.ok) throw new BunWasmAssetError(`${url}: HTTP ${response.status}`);
  const limited = await openLimitedBody(response, expectedBytes + COMPRESSED_SIZE_MARGIN);
  const body = limited.prefix[0] === 0x1f && limited.prefix[1] === 0x8b
    ? limited.stream.pipeThrough(new DecompressionStream("gzip"))
    : limited.stream;
  const bytes = await readLimited(body, expectedBytes);
  if (bytes.length !== expectedBytes) throw new BunWasmAssetError(`Guest byte count mismatch: expected ${expectedBytes}, received ${bytes.length}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  if (hash !== expectedHash) throw new BunWasmAssetError(`Guest SHA-256 mismatch: expected ${expectedHash}, received ${hash}`);
  return bytes;
}
