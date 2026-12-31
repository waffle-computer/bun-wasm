import { expect, spyOn, test } from "bun:test";
import { BunWasmAssetError, loadFile, type BunWasmFile } from "../../src/program-files.js";

const KIB = 1024;
const wasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
const sha256 = (bytes: Uint8Array): string => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
const file: BunWasmFile = { url: "https://example.test/bun.wasm", bytes: wasm.length, sha256: sha256(wasm) };
const answering = (body: BodyInit | null, status = 200) => async () => new Response(body, { status });

test("answers with the file that was published", async () => {
  const asked: string[] = [];
  const bytes = await loadFile(file, async url => { asked.push(url); return new Response(wasm); });
  expect(bytes).toEqual(wasm);
  expect(asked).toEqual([file.url]);
});

test("refuses other bytes of the same length", async () => {
  const changed = wasm.slice();
  changed[4] = 2;
  await expect(loadFile(file, answering(changed))).rejects.toThrow("SHA-256 mismatch");
  await expect(loadFile(file, answering(Bun.gzipSync(changed)))).rejects.toThrow("SHA-256 mismatch");
});

test("refuses a shorter file, an answer without one, and an HTTP error", async () => {
  await expect(loadFile(file, answering(wasm.slice(1)))).rejects.toThrow("byte count mismatch");
  await expect(loadFile(file, answering(null))).rejects.toThrow("no body");
  await expect(loadFile(file, answering("not here", 404))).rejects.toThrow("HTTP 404");
});

test("asks for nothing when the description of the file is invalid", async () => {
  const never = async () => { throw new Error("It was asked for"); };
  for (const wrong of [{ sha256: "bad" }, { sha256: file.sha256.toUpperCase() }, { bytes: 7 }, { bytes: Number.NaN }]) {
    await expect(loadFile({ ...file, ...wrong }, never)).rejects.toBeInstanceOf(BunWasmAssetError);
  }
});

test("compares with the description as it was before the request", async () => {
  const changed = wasm.slice();
  changed[4] = 2;
  const description = { ...file };
  await expect(loadFile(description, async () => {
    description.sha256 = sha256(changed);
    return new Response(changed);
  })).rejects.toThrow("SHA-256 mismatch");
});

test("unpacks a compressed file, and compares what was in it", async () => {
  expect(await loadFile(file, answering(Bun.gzipSync(wasm)))).toEqual(wasm);
});

test("sees that a file is compressed when its first two bytes come apart", async () => {
  const compressed = Bun.gzipSync(wasm);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(compressed.slice(0, 1));
      controller.enqueue(compressed.slice(1));
      controller.close();
    },
  });
  expect(await loadFile(file, answering(body))).toEqual(wasm);
});

test("stops reading an answer that is longer than the file", async () => {
  let produced = 0;
  const { promise: cancelled, resolve: cancel } = Promise.withResolvers<void>();
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      produced++;
      controller.enqueue(new Uint8Array(16));
    },
    cancel: () => cancel(),
  });
  await expect(loadFile(file, answering(body))).rejects.toThrow("exceeds the declared size");
  await cancelled;
  expect(produced).toBeLessThan(10);
});

test("stops at a first piece that is larger than any compressed copy", async () => {
  const { promise: cancelled, resolve: cancel } = Promise.withResolvers<void>();
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(128 * KIB)); },
    cancel: () => cancel(),
  });
  await expect(loadFile(file, answering(body))).rejects.toThrow("compressed size limit");
  await cancelled;
});

test("tells the size limit even if the source can't be cancelled", async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(128 * KIB)); },
    cancel: () => Promise.reject(new Error("can't be cancelled")),
  });
  await expect(loadFile(file, answering(body))).rejects.toThrow("compressed size limit");
});

test("stops unpacking what grows beyond the size of the file", async () => {
  const compressed = Bun.gzipSync(new Uint8Array(512 * KIB));
  expect(compressed.length).toBeLessThan(64 * KIB);
  await expect(loadFile(file, answering(compressed))).rejects.toThrow("exceeds the declared size");
});

// Safari can hang for good in that call: https://bugs.webkit.org/show_bug.cgi?id=330031
test("never releases a reader, whether the file is right or not", async () => {
  const release = spyOn(ReadableStreamDefaultReader.prototype, "releaseLock");
  try {
    await loadFile(file, answering(wasm));
    await loadFile(file, answering(Bun.gzipSync(wasm)));
    for (const wrong of [new Uint8Array(128 * KIB), new Uint8Array(16), Bun.gzipSync(new Uint8Array(512 * KIB))]) {
      await expect(loadFile(file, answering(wrong))).rejects.toBeInstanceOf(BunWasmAssetError);
    }
    expect(release).not.toHaveBeenCalled();
  } finally {
    release.mockRestore();
  }
});
