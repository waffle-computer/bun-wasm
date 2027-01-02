import { expect, test } from "bun:test";
import { bootstrapFixture } from "./fixtures/whole-bootstrap";
import { constructNativeReadable } from "../web/src/native-direct-stream";

const DirectReadable = new Proxy(ReadableStream, {
  construct(target, args, newTarget) {
    return constructNativeReadable(target, args, newTarget, args[0], () => {});
  },
});

async function collect(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const parts: number[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return new TextDecoder().decode(new Uint8Array(parts));
    parts.push(...value);
  }
}

test("bootstrapping a guest keeps each stream constructor in its own realm", () => {
  const guest = bootstrapFixture();
  expect(guest.evaluate("new ReadableStream().constructor === ReadableStream")).toBe(true);
  expect(guest.evaluate("ReadableStream")).not.toBe(ReadableStream);
  expect(new ReadableStream().constructor).toBe(ReadableStream);
});

test("a React-shaped synchronous producer writes, flushes and ends", async () => {
  const written: unknown[] = [];
  const stream = new DirectReadable({
    type: "direct",
    pull(controller: { write(chunk: unknown): unknown; flush?(): unknown; end(): void }) {
      written.push(controller.write("<html>é"), controller.write(new TextEncoder().encode("</html>")));
      controller.flush?.();
      controller.end();
    },
  } as unknown as UnderlyingDefaultSource, { highWaterMark: 2048 });
  expect(stream).toBeInstanceOf(DirectReadable);
  expect(stream.constructor).toBe(ReadableStream);
  expect(await collect(stream)).toBe("<html>é</html>");
  expect(written).toEqual([8, 7]);
});

test("writes past the watermark return a pressure promise settled on delivery", async () => {
  let pressure: unknown;
  const stream = new DirectReadable({
    type: "direct",
    async pull(controller: { write(chunk: unknown): unknown; end(): void }) {
      expect(controller.write("ab")).toBe(2);
      pressure = controller.write("cdef");
      expect(pressure).toBeInstanceOf(Promise);
      expect(await pressure).toBe(4);
      controller.write("g");
      controller.end();
    },
  } as unknown as UnderlyingDefaultSource, { highWaterMark: 4 });
  expect(await collect(stream)).toBe("abcdefg");
});

test("cancel and producer errors keep their reason identity", async () => {
  const reason = new Error("stop");
  let cancelled: unknown;
  const open = new DirectReadable({ type: "direct", pull() {}, cancel(value: unknown) { cancelled = value; } } as unknown as UnderlyingDefaultSource);
  const reader = open.getReader();
  void reader.read();
  await reader.cancel(reason);
  expect(cancelled).toBe(reason);

  const failure = new Error("render failed");
  const failing = new DirectReadable({ type: "direct", pull(controller: { error(error: unknown): void }) { controller.error(failure); } } as unknown as UnderlyingDefaultSource);
  await expect(failing.getReader().read()).rejects.toBe(failure);
  const thrown = new DirectReadable({ type: "direct", pull() { throw failure; } } as unknown as UnderlyingDefaultSource);
  await expect(thrown.getReader().read()).rejects.toBe(failure);
});

test("other stream types keep the native conversion", () => {
  expect(() => new DirectReadable({ type: "other" } as unknown as UnderlyingDefaultSource)).toThrow();
  expect(() => new DirectReadable({ type: "direct" } as unknown as UnderlyingDefaultSource, { highWaterMark: -1 })).toThrow(RangeError);
  expect(new DirectReadable({ type: "bytes" })).toBeInstanceOf(DirectReadable);
  expect(new DirectReadable({ start(controller) { controller.close(); } })).toBeInstanceOf(DirectReadable);
});

type Sink = { write(chunk: unknown): unknown; end(): void };
const settle = (promise: Promise<unknown>) => promise.then(() => "fulfilled", (reason: unknown) => reason);

test("a throwing source cancel rejects the cancel promise with the exact value", async () => {
  for (const thrown of [{ exact: "failure" }, false]) {
    const stream = new DirectReadable({ type: "direct", pull() {}, cancel() { throw thrown; } } as unknown as UnderlyingDefaultSource);
    let result: Promise<void> | undefined;
    expect(() => { result = stream.getReader().cancel("requested"); }).not.toThrow();
    expect(await settle(result!)).toBe(thrown);
  }
});

test("a thenable pull result resumes queued reads after it settles", async () => {
  let pulls = 0;
  let thenReads = 0;
  const stream = new DirectReadable({
    type: "direct",
    pull(controller: Sink) {
      controller.write(String(++pulls));
      if (pulls === 2) controller.end();
      return { get then() { thenReads++; return (resolve: () => void) => queueMicrotask(resolve); } };
    },
  } as unknown as UnderlyingDefaultSource);
  const reader = stream.getReader();
  const values = await Promise.all([reader.read(), reader.read(), reader.read()]);
  expect(values.map(value => value.done ? "done" : new TextDecoder().decode(value.value))).toEqual(["1", "2", "done"]);
  expect([pulls, thenReads]).toEqual([2, 2]);

  const rejected = new DirectReadable({ type: "direct", pull() { return { then(_: unknown, reject: (reason: unknown) => void) { reject(false); } }; } } as unknown as UnderlyingDefaultSource);
  expect(await settle(rejected.getReader().read())).toBe(false);
});

test("a synchronous producer without output is not pulled again", async () => {
  for (const returned of [undefined, {}]) {
    let pulls = 0;
    const stream = new DirectReadable({ type: "direct", pull() { pulls++; return returned; } } as unknown as UnderlyingDefaultSource);
    const reader = stream.getReader();
    void reader.read();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(pulls).toBe(1);
    await reader.cancel();
  }
});
