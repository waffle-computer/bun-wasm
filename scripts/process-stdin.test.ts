import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Readable } from "node:stream";
import { runInThisContext } from "node:vm";
import { poll } from "./spawn-runtime-proc-fixture";

/** What `procRead` answers when there is nothing yet, at the end, and for two failures. */
const Answer = { Wait: -6, End: 0, Closed: -8, Broken: -29 } as const;
const CHUNK_BYTES = 64 * 1024;
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

function factory(name: string) {
  const source = readFileSync(new URL(`../crates/bunwasm-runtime/src/js/${name}`, import.meta.url), "utf8");
  const emitted = new Bun.Transpiler({ loader: name.endsWith(".ts") ? "ts" : "js" }).transformSync(`globalThis.factory = ${source}`);
  return runInThisContext(emitted + ";globalThis.factory");
}

type Stdin = Readable & { ref(): Stdin; unref(): Stdin };
interface Source { readonly stream: ReadableStream<Uint8Array> }

/** The modules that read standard input over the real waiters of net.js, with a descriptor that says what a test wants. */
function fixture() {
  const answers: (string | Uint8Array | number)[] = [];
  const closed: number[] = [];
  let reads = 0;
  const loaded = new Map<string, unknown>(Object.entries({
    poll, streams: { ReadableStream }, http_common: {}, websocket: { clientClass: () => class {} },
  }));
  const internal = {
    primordials: { Boolean }, nextTick: process.nextTick,
    native: {
      isatty: () => false, wake() {}, fstat: () => ({ mode: 0o010000 }),
      procRead(fd: number, size: number) {
        expect([fd, size]).toEqual([0, CHUNK_BYTES]);
        const answer = answers.shift() ?? Answer.Wait;
        if (answer !== Answer.Wait) reads++;
        return typeof answer === "number" ? answer : new Uint8Array(Buffer.from(answer as string));
      },
      procClose(fd: number) { closed.push(fd); return 0; },
    },
    web: { Request, Response, Headers }, ioPending: () => 0, pumpIo: () => false,
    concatBytes: (bytes: Uint8Array[]) => Buffer.concat(bytes),
    promiseThen: (promise: Promise<unknown>, fulfilled: () => unknown, rejected: () => unknown) => promise.then(fulfilled, rejected),
    builtin(name: string): unknown {
      if (name === "node:fs") return { ReadStream };
      return name === "node:stream" ? core.Stream : require(name);
    },
    require(name: string): unknown {
      if (!loaded.has(name)) loaded.set(name, factory(name === "net" ? "net.js" : `${name}.ts`)(internal) ?? {});
      return loaded.get(name);
    },
  };
  const core = factory("node_stream_core.js")(internal);
  class ReadStream extends core.Stream.Readable {
    constructor() { super({ highWaterMark: CHUNK_BYTES, autoDestroy: false }); }
  }
  const { stream } = (internal.require("input_source") as { standard(): Source }).standard();
  const stdin = (internal.require("process_stdin") as () => Stdin)();
  async function pump() {
    internal.pumpIo();
    await tick();
  }
  const lines = (console: object) => (internal.require("console_lines") as (console: object) => AsyncGenerator<string>)(console);
  return { stdin, stream, answers, closed, pump, lines, reads: () => reads, isHeld: () => internal.ioPending() > 0 };
}

test("a chunk comes before the end, and timers go on while the input is open", async () => {
  const f = fixture();
  const seen: string[] = [];
  f.stdin.setEncoding("utf8").on("data", chunk => seen.push(chunk));
  await tick();
  await f.pump();
  expect([seen, f.isHeld()]).toEqual([[], true]);
  f.answers.push("hello\n");
  await f.pump();
  await tick();
  expect(seen).toEqual(["hello\n"]);
  expect([f.stdin.readableEnded, f.isHeld()]).toEqual([false, true]);
  f.answers.push(Answer.End);
  await f.pump();
  await tick();
  expect([f.stdin.readableEnded, f.isHeld()]).toEqual([true, false]);
});

test("a stream that nobody takes from reads one chunk ahead of its buffer and no more", async () => {
  const f = fixture();
  const chunk = new Uint8Array(CHUNK_BYTES);
  f.answers.push(chunk, chunk, chunk, chunk, "tail", Answer.End);
  f.stdin.on("readable", () => {});
  for (let turn = 0; turn < 10; turn++) await f.pump();
  expect(f.reads()).toBeLessThanOrEqual(3);
  let size = 0;
  f.stdin.removeAllListeners("readable");
  f.stdin.on("data", data => { size += data.length; }).resume();
  for (let turn = 0; turn < 20; turn++) await f.pump();
  expect(size).toBe(4 * CHUNK_BYTES + "tail".length);
});

test("a paused stream leaves the input alone, and what it had read ahead is there for the next reader", async () => {
  const f = fixture();
  f.answers.push("first", "second");
  f.stdin.once("data", () => f.stdin.pause());
  for (let turn = 0; turn < 3; turn++) await f.pump();
  const reads = f.reads();
  f.answers.push("third");
  for (let turn = 0; turn < 3; turn++) await f.pump();
  expect([f.reads(), f.isHeld(), f.stream.locked]).toEqual([reads, false, false]);
  let text = "";
  f.stdin.on("data", data => { text += String(data); }).resume();
  for (let turn = 0; turn < 5; turn++) await f.pump();
  expect(text).toBe("secondthird");
});

// In Bun such a reader waits forever.
test("a reader and the lines of console go on where process.stdin stopped", async () => {
  const f = fixture();
  f.answers.push("one\n");
  f.stdin.once("data", () => f.stdin.pause());
  for (let turn = 0; turn < 3; turn++) await f.pump();
  const reader = f.stream.getReader();
  const read = reader.read();
  expect(f.isHeld()).toBe(true);
  f.answers.push("two\n");
  await f.pump();
  expect(String(Buffer.from((await read).value!))).toBe("two\n");
  reader.releaseLock();
  const line = f.lines({}).next();
  f.answers.push("thr", "ee\n");
  for (let turn = 0; turn < 3; turn++) await f.pump();
  expect(await line).toEqual({ value: "three", done: false });
});

test("destroy gives the input up without closing it", async () => {
  const f = fixture();
  f.stdin.resume();
  await f.pump();
  f.stdin.destroy();
  await tick();
  f.answers.push("for somebody else");
  await f.pump();
  expect([f.reads(), f.isHeld(), f.stream.locked, f.closed]).toEqual([0, false, false, []]);
});

test("a failed read has the name of its error, and a closed descriptor is an empty input", async () => {
  const broken = fixture();
  const failure = new Promise<Error & { code: string }>(resolve => broken.stdin.once("error", resolve));
  broken.answers.push(Answer.Broken);
  broken.stdin.resume();
  await broken.pump();
  expect((await failure).code).toBe("EIO");
  expect([broken.isHeld(), broken.stdin.destroyed]).toEqual([false, true]);

  const none = fixture();
  const events: string[] = [];
  for (const event of ["error", "end"]) none.stdin.on(event, () => events.push(event));
  none.answers.push(Answer.Closed);
  none.stdin.resume();
  for (let turn = 0; turn < 3; turn++) await none.pump();
  expect(events).toEqual(["end"]);
});

test("a character that comes in two chunks is one, and the end is told once", async () => {
  const f = fixture();
  let text = "";
  f.stdin.setEncoding("utf8").on("readable", () => {
    for (let chunk; (chunk = f.stdin.read()) !== null;) text += chunk;
  });
  f.answers.push(new Uint8Array([0xe2]), new Uint8Array([0x82, 0xac]), Answer.End);
  for (let turn = 0; turn < 5; turn++) await f.pump();
  expect([text, f.stdin.readableEnded, f.stdin.read()]).toEqual(["€", true, null]);
  expect((await f.stdin[Symbol.asyncIterator]().next()).done).toBe(true);
});
