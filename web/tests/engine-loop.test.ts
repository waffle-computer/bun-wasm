import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createIoPumpGate } from "../src/io-pump-gate.ts";
import type { NewsListener } from "../src/news-listener.ts";

// Turns of the browser engine's event loop: when it looks at descriptors, what it waits for, and
// how it ends. The runtime and the scheduler are stubbed.
const source = readFileSync(new URL("../src/engine-host.js", import.meta.url), "utf8")
  .replace(/^import .*;\n/gm, "")
  .replace("export function startEngineHost", "function startEngineHost");
const EngineHost = runInNewContext(source + "\nEngineHost;", {
  TextEncoder, TextDecoder, URL, Blob, setTimeout, clearTimeout, queueMicrotask, Atomics, AggregateError,
  createScriptEvaluation: () => ({}), hostCrypto: () => undefined, transferArrayBuffers: undefined, isWasmMemoryBuffer: undefined,
});

interface Turn { next?: number; untilTimer?: number; pendingAsync?: number; io?: number }

function engine({ next = -1, untilTimer = next, pendingAsync = 0, io = 0 }: Turn) {
  const order: string[] = [];
  const delays: number[] = [];
  const waits: number[] = [];
  const statuses: unknown[] = [];
  const news = new Int32Array(new SharedArrayBuffer(4));
  let finished = 0;
  const newsListener: NewsListener = {
    listen(seen) { waits.push(seen); },
    stop() { order.push("stop"); },
  };
  const host = Object.assign(Object.create(EngineHost.prototype), {
    exited: false, testComplete: false, pendingAsync, timer: null, postGcTimer: null, newsListener,
    o: { news, onExit(code: number) { order.push(`exit ${code}`); } },
    native: { closeAllDirs() {}, restoreTerminal() {}, tlsDispose() { order.push("tls"); } },
    internal: {
      workerStartup: { cancel() { order.push("cancel"); } },
      pumpSignals() { order.push("signals"); return false; },
      runTimers() { order.push("timers"); return next; },
      untilNextTimer: () => untilTimer,
      ioPending: () => io,
      pumpIo(force: boolean) { order.push(`io ${force}`); return false; },
    },
    guard<T>(callback: () => T) { return callback(); },
    schedule(delay: number) { delays.push(delay); },
    flush() {}, finish() { finished++; },
    resolveDone(code: unknown) { statuses.push(code); },
  });
  return { host, news, order, delays, waits, statuses, finished: () => finished };
}

test("a turn takes signals before timers, and descriptors after both", () => {
  const { host, order } = engine({ next: 1000, io: 1 });
  host.pump();
  expect(order).toEqual(["signals", "timers", "io true"]);
});

for (const turn of [{ io: 1 }, { pendingAsync: 1 }]) test(`an idle turn waits for the kernel's news alone with ${JSON.stringify(turn)}`, () => {
  const { host, delays, waits, finished } = engine(turn);
  host.pump();
  expect(waits).toEqual([0]);
  expect(delays).toEqual([]);
  expect(finished()).toBe(0);
});

for (const turn of [{ io: 1 }, { pendingAsync: 1 }]) test(`a turn waits for a timer without a reference too with ${JSON.stringify(turn)}`, () => {
  const { host, delays, waits } = engine({ ...turn, untilTimer: 40 });
  host.pump();
  expect(waits).toEqual([0]);
  expect(delays).toEqual([40]);
});

test("a timer without a reference doesn't keep the loop alive", () => {
  const { host, delays, finished } = engine({ untilTimer: 40 });
  host.pump();
  expect(delays).toEqual([]);
  expect(finished()).toBe(1);
});

test("a turn with a later timer waits for the news and the timer, whole", () => {
  const { host, delays, waits } = engine({ next: 1000 });
  host.pump();
  expect(waits).toEqual([0]);
  expect(delays).toEqual([1000]);
});

test("news from before a turn is not waited for again, and news during it ends the wait after it", () => {
  const { host, news, waits } = engine({ io: 1 });
  Atomics.store(news, 0, 7);
  host.internal.pumpIo = () => { Atomics.store(news, 0, 8); return false; };
  host.pump();
  expect(waits).toEqual([7]);
});

test("a turn that got something done comes back at once and waits for nothing", () => {
  for (const next of [-1, 1000]) {
    const { host, delays, waits } = engine({ next, io: 1 });
    host.internal.pumpIo = () => true;
    host.pump();
    expect(delays).toEqual([0]);
    expect(waits).toEqual([]);
  }
});

test("a turn that ran a signal's listener comes back at once, because its promise jobs run only after it", () => {
  for (const next of [-1, 1000]) {
    const { host, delays, waits } = engine({ next, io: 1 });
    host.internal.pumpSignals = () => true;
    host.pump();
    expect(delays).toEqual([0]);
    expect(waits).toEqual([]);
  }
});

test("between two immediates descriptors are looked at only if something happened", () => {
  const { host, order, delays } = engine({ next: 0, io: 1 });
  host.pump();
  expect(order).toEqual(["signals", "timers", "io false"]);
  expect(delays).toEqual([0]);
});

test("a waiter without a reference is served while something else keeps the loop alive, and never keeps it itself", () => {
  const alive = engine({ next: 1000 });
  alive.host.pump();
  expect(alive.order).toContain("io true");
  const idle = engine({});
  idle.host.pump();
  expect(idle.order).toEqual(["signals", "timers"]);
  expect(idle.waits).toEqual([]);
  expect(idle.finished()).toBe(1);
});

test("a signal handler that exits ends the turn", () => {
  const { host, order, delays, waits, finished } = engine({ next: 0 });
  host.internal.pumpSignals = () => { order.push("signal exit"); host.exited = true; };
  host.pump();
  host.pump();
  expect(order).toEqual(["signal exit"]);
  expect(delays).toEqual([]);
  expect(waits).toEqual([]);
  expect(finished()).toBe(0);
});

for (const [input, expected] of [[-1, 255], [-2147483648, 0], [256, 0], [511, 255], [143, 143], [0, 0], [undefined, 0]] as const) {
  test(`exit ${input} publishes the byte ${expected}`, () => {
    const statuses: number[] = [];
    const host = Object.assign(Object.create(EngineHost.prototype), { o: {}, exit(code: number) { statuses.push(code); } });
    expect(() => host.valueNatives().exit(input)).toThrow();
    expect(statuses).toEqual([expected]);
  });
}

test("the end stops the wait and disposes TLS before it is told, once", () => {
  const { host, order, statuses } = engine({});
  host.exit(0);
  host.exit(0);
  expect(order).toEqual(["cancel", "tls", "stop", "exit 0"]);
  expect(statuses).toEqual([0]);
});

test("the rest of the end still happens when a part of it throws, and every error is kept", () => {
  const { host, order, statuses } = engine({});
  const errors = ["cancel", "tls", "exit"].map(name => new Error(name));
  host.internal.workerStartup.cancel = () => { throw errors[0]; };
  host.native.tlsDispose = () => { throw errors[1]; };
  host.o.onExit = () => { throw errors[2]; };
  let caught: unknown;
  try { host.exit(1); } catch (error) { caught = error; }
  if (!(caught instanceof AggregateError)) throw new Error("Expected every cleanup error");
  expect(caught.errors).toEqual(errors);
  expect(order).toEqual(["stop"]);
  expect(statuses).toEqual([1]);
  host.exit(1);
  expect(statuses).toEqual([1]);
});

test("a single error of the end is thrown as it is", () => {
  const { host, order } = engine({});
  const failure = new Error("cancel");
  host.internal.workerStartup.cancel = () => { throw failure; };
  expect(() => host.exit(1)).toThrow(failure);
  expect(order).toEqual(["tls", "stop", "exit 1"]);
});

test("turns between timers skip the descriptors until there is news, a new waiter or progress", () => {
  const news = new Int32Array(new SharedArrayBuffer(4));
  const gate = createIoPumpGate(news);
  const turn = (progressed = false, force = false) => {
    const runs = gate.beginPump(force);
    if (runs) gate.endPump(progressed);
    return runs;
  };
  expect(turn()).toBe(true);
  for (let index = 0; index < 500; index++) expect(turn()).toBe(false);
  Atomics.add(news, 0, 1);
  expect([turn(), turn()]).toEqual([true, false]);
  gate.markIoDirty();
  expect([turn(true), turn(), turn()]).toEqual([true, true, false]);
  expect([turn(false, true), turn()]).toEqual([true, false]);
  // News that comes while the waiters are stepped counts for the next turn.
  gate.markIoDirty();
  expect(gate.beginPump()).toBe(true);
  Atomics.add(news, 0, 1);
  gate.endPump(false);
  expect([turn(), turn()]).toEqual([true, false]);
});
