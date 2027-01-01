import { readFileSync } from "node:fs";
import { Buffer } from "node:buffer";
import * as nodePath from "node:path";
import { createContext, runInContext, runInNewContext } from "node:vm";
import { EventEmitter } from "node:events";
import * as nodeStream from "node:stream";
import { inspect } from "node:util";
import { resourceFrames, type ContextSlot } from "./resource-frame-source";

// spawn.ts against an in-memory kernel: descriptors, pipes with reference counts, and waiting.
// The real natives are covered by the tests of `bunwasm-process` and by the browser suites.
const factoryOf = (name: string) => {
  const text = readFileSync(new URL(`../crates/bunwasm-runtime/src/js/${name}.ts`, import.meta.url), "utf8");
  // Types can stand before the factory.
  return new Bun.Transpiler({ loader: "ts" }).transformSync(text.replace(/^\(function/m, "globalThis.factory = (function"));
};
const source = factoryOf("spawn");
interface Poll {
  readable(fd: number): Uint8Array;
  writable(fd: number): Uint8Array;
  childExit(pid: number): Uint8Array;
  readonly nothing: Uint8Array;
  readonly FOREVER: number;
}
interface Lines { add(bytes: Uint8Array): void; next(): string | null; clear(): void; readonly waiting: number }
/** poll.ts itself, for fakes of the runtime's `require`. */
export const poll: Poll = runInNewContext(factoryOf("poll"), { Uint8Array, Int32Array })();
/** message_lines.ts itself. */
export const messageLines: { open(): Lines; pieces(line: string): string[]; readonly LONGEST_TEXT: number; readonly TOO_LARGE: string } = runInNewContext(factoryOf("message_lines"), { TextDecoder })();
/** The kind and the descriptor or process of each subscription. */
export function decode(subscriptions: Uint8Array): [kind: number, id: number][] {
  const words = new Int32Array(subscriptions.slice().buffer);
  return Array.from({ length: words.length / 2 }, (_, index) => [words[index * 2]!, words[index * 2 + 1]!]);
}

/** received_value.ts itself. */
const { describeReceived } = runInNewContext(factoryOf("received_value"))({
  stringIntrinsics: { slice: (text: string, from: number, to: number) => text.slice(from, to), indexOf: (text: string, part: string) => text.indexOf(part) },
});
/** The natives of worker_codec.ts. */
const encodings = {
  base64Encode: (bytes: Uint8Array) => Buffer.from(bytes).toString("base64"),
  base64Decode: (text: string) => new Uint8Array(Buffer.from(text, "base64")),
  transferArrayBuffers() {},
};

const EAGAIN = -6;
const ECHILD = -12;
const ENOENT = -44;
const ENOTDIR = -54;
const ESRCH = -71;

interface FakePipe { chunks: Uint8Array[]; queuedBytes: number; readers: number; writers: number; capacity: number }
/** How a child ended, as `procWait` says it. */
export type ProcessExit = [kind: 0, code: number] | [kind: 1, signal: number];
/** What spawn.ts passes to `procSpawn`. */
interface SpawnRequest {
  file: string;
  search: string | undefined;
  argv: string[];
  env: Record<string, string>;
  cwd: string;
  descriptors: (number | null)[];
  detached: boolean;
}
interface FakeChild {
  pid: number; request: SpawnRequest;
  selected: ProcessExit | null; status: ProcessExit | null;
  held: Map<number, { pipe: FakePipe; write: boolean }>; collected: boolean;
}
/** The natives spawn.ts calls, as this fake serves them. Tests may replace any of these with a failing one. */
interface FakeNative {
  cwd(): string;
  now(): number;
  procCanRun(path: string): boolean;
  procPipe(keepWrite: boolean): [number, number] | number;
  procClose(fd: number): number;
  procSpawn(file: string, search: string | undefined, argv: string[], env: string[], cwd: string, descriptors: (number | null)[], detached: boolean): number;
  procRead(fd: number, capacity?: number): Uint8Array | number;
  procWrite(fd: number, bytes: Uint8Array): number;
  procWait(id: number): ProcessExit | number;
  procKill(id: number, signal: number): number;
  procPoll(subscriptions: Uint8Array, timeout?: number): number;
}
interface ServiceOptions {
  failSpawn?: number;
  now?: () => number;
  onSpawn?(child: FakeChild): void;
  onPoll?(turn: number): void;
  pipeCapacity?: number;
}

export function service(options: ServiceOptions = {}) {
  const pipes = new Map<number, { pipe: FakePipe; write: boolean }>();
  const children = new Map<number, FakeChild>();
  const calls: string[] = [];
  let next = 5;
  let pid = 100;
  let polls = 0;
  const release = (entry: { pipe: FakePipe; write: boolean }) => { if (entry.write) entry.pipe.writers--; else entry.pipe.readers--; };
  const retain = (entry: { pipe: FakePipe; write: boolean }) => { if (entry.write) entry.pipe.writers++; else entry.pipe.readers++; };
  const select = (child: FakeChild, outcome: ProcessExit) => { child.selected ??= outcome; };
  // Selection wins races immediately; publication follows guest teardown and releases its pipes.
  const publish = (child: FakeChild) => {
    if (child.status) return;
    if (!child.selected) throw new Error("cannot publish an unselected process outcome");
    child.status = child.selected;
    for (const entry of child.held.values()) release(entry);
    child.held.clear();
  };
  const stop = (child: FakeChild, outcome: ProcessExit) => {
    if (child.selected) return;
    select(child, outcome);
    publish(child);
  };
  const native: FakeNative = {
    cwd: () => "/work", now: options.now ?? (() => Date.now()),
    procCanRun: () => true,
    procPipe() {
      const pipe: FakePipe = { chunks: [], queuedBytes: 0, readers: 1, writers: 1, capacity: options.pipeCapacity ?? Number.POSITIVE_INFINITY };
      const ends = [next++, next++] as [number, number];
      pipes.set(ends[0], { pipe, write: false });
      pipes.set(ends[1], { pipe, write: true });
      return ends;
    },
    procClose(fd: number) {
      const entry = pipes.get(fd);
      if (!entry) return -8;
      pipes.delete(fd);
      release(entry);
      return 0;
    },
    procSpawn(file, search, argv, env, cwd, descriptors, detached) {
      calls.push("spawn");
      if (options.failSpawn) return options.failSpawn;
      if (cwd === "/work/file.txt") return ENOTDIR;
      if (!["/", "/work", "/tmp"].includes(cwd)) return ENOENT;
      const variables = Object.fromEntries(env.map((entry) => [entry.slice(0, entry.indexOf("=")), entry.slice(entry.indexOf("=") + 1)]));
      const request: SpawnRequest = { file, search, argv, env: variables, cwd, descriptors, detached };
      const child: FakeChild = { pid: pid++, request, selected: null, status: null, held: new Map(), collected: false };
      for (const [number, parent] of descriptors.entries()) {
        const entry = parent === null ? undefined : pipes.get(parent);
        if (!entry) continue; // inherited stdio, or nothing
        retain(entry);
        child.held.set(number, entry);
      }
      children.set(child.pid, child);
      options.onSpawn?.(child);
      return child.pid;
    },
    procRead(fd: number) {
      const entry = pipes.get(fd);
      if (!entry) return -8;
      const chunk = entry.pipe.chunks.shift();
      if (chunk) {
        entry.pipe.queuedBytes -= chunk.length;
        return chunk;
      }
      return entry.pipe.writers === 0 ? 0 : EAGAIN;
    },
    procWrite(fd: number, bytes: Uint8Array) {
      const entry = pipes.get(fd);
      if (!entry) return -8;
      if (entry.pipe.readers === 0) return -64;
      const available = entry.pipe.capacity - entry.pipe.queuedBytes;
      if (available <= 0) return EAGAIN;
      const count = Math.min(available, bytes.length);
      entry.pipe.chunks.push(bytes.slice(0, count));
      entry.pipe.queuedBytes += count;
      return count;
    },
    procWait(id: number) {
      const child = children.get(id);
      if (!child || child.collected) return ECHILD;
      if (!child.status) return EAGAIN;
      child.collected = true;
      return child.status;
    },
    /** A negative number is the group of a detached child. */
    procKill(id: number, signal: number) {
      calls.push(`kill:${id < 0 ? "group:" : ""}${signal}`);
      const child = children.get(Math.abs(id));
      if (!child || (id < 0 && !child.request.detached)) return ESRCH;
      stop(child, [1, signal]);
      return 0;
    },
    procPoll(subscriptions: Uint8Array) {
      calls.push(`poll:${decode(subscriptions).length}`);
      options.onPoll?.(++polls);
      return 0;
    },
  };
  return {
    native, calls, children, pipes, select, publish,
    exit(child: FakeChild, code: number) { select(child, [0, code]); publish(child); },
    childClose(child: FakeChild, fd: number) {
      const entry = child.held.get(fd)!;
      child.held.delete(fd);
      release(entry);
    },
    /** What a child process would write to its descriptor. */
    childWrite(child: FakeChild, fd: number, text: string) {
      const entry = child.held.get(fd)!;
      const chunk = new TextEncoder().encode(text);
      entry.pipe.chunks.push(chunk);
      entry.pipe.queuedBytes += chunk.length;
    },
    childWriteBytes(child: FakeChild, fd: number, chunk: Uint8Array) {
      const entry = child.held.get(fd)!;
      const copy = chunk.slice();
      entry.pipe.chunks.push(copy);
      entry.pipe.queuedBytes += copy.length;
    },
    childRead(child: FakeChild, fd: number) {
      const entry = child.held.get(fd)!;
      const chunk = entry.pipe.chunks.shift();
      if (chunk) {
        entry.pipe.queuedBytes -= chunk.length;
        return new TextDecoder().decode(chunk);
      }
      return entry.pipe.writers === 0 ? null : "";
    },
    open: () => pipes.size,
  };
}

/** A waiter spawn.ts registers with the I/O pump: `step` returns true once it is done. */
export interface IoWaiter { ref?: boolean; step(): unknown; fail?(error: unknown): void; subscriptions?(): Uint8Array }

interface TestTimers {
  setTimeout(callback: () => void, delay: number): unknown;
  clearTimeout(handle: unknown): void;
  setImmediate: typeof setImmediate;
}

export function load(fake: ReturnType<typeof service>, options: { Error?: new(message?: string) => Error; execArgv?: string[]; timers?: TestTimers; spawnArguments?: (argv: string[], cwd: unknown) => string[]; contexts?: ContextSlot } = {}) {
  const waiters: IoWaiter[] = [];
  const process = Object.assign(new EventEmitter(), { env: { HOME: "/home", PATH: "/bin:/usr/bin" }, execArgv: options.execArgv ?? [], execPath: "bun", exitCode: 0, cwd: () => "/work" });
  const factory = runInNewContext(source, {
    ReadableStream, Response, URL, TextEncoder, TextDecoder, Promise, process,
    ...(options.Error ? { Error: options.Error } : {}),
  });
  const modules: Record<string, unknown> = { poll, message_lines: messageLines, buffer: { Buffer }, path: nodePath, net: {}, events: EventEmitter, process, package_scripts: { spawnArguments: options.spawnArguments ?? ((argv: string[]) => argv) }, resource_frame: resourceFrames(options.contexts) };
  const internal = {
    primordials: { Boolean },
    programIdentity: () => [41, 1],
    describeReceived,
    native: Object.assign(fake.native, encodings),
    web: { ReadableStream, Response, DOMException, EventTarget },
    realTimers: options.timers ?? { setTimeout, clearTimeout, setImmediate },
    toUint8: (value: ArrayBufferView) => new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
    concatBytes: (chunks: Uint8Array[]) => Buffer.concat(chunks),
    nextTick: (callback: () => void) => queueMicrotask(callback),
    builtin: (name: string) => name === "node:stream" ? nodeStream : (() => { throw new Error(`Unexpected builtin ${name}`); })(),
    addIoWaiter(waiter: IoWaiter) { waiters.push(waiter); return waiter; },
    require(name: string) {
      if (!(name in modules)) throw new Error(`Unexpected module ${name}`);
      return modules[name];
    },
  };
  modules.child_ipc = runInNewContext(factoryOf("child_ipc"), { TextEncoder })(internal);
  modules.inspect = { nodeInspect: inspect };
  // One context for both halves of the clone, whose values are those of the test.
  const clones = createContext({ ArrayBuffer, SharedArrayBuffer, DataView, Uint8Array, Map, Set, Date, RegExp, Error, TypeError, RangeError, DOMException, Blob, EventTarget, WebAssembly, Object, Array, Number, String, BigInt, Symbol, Promise });
  modules.structured_clone = runInContext(factoryOf("structured_clone"), clones)(internal);
  modules.worker_codec = runInContext(factoryOf("worker_codec"), clones)(internal);
  modules.value_codec = runInContext(factoryOf("value_codec"), clones)(internal);
  const module = factory(internal);
  /** Match pumpIo: remove a throwing waiter before handing the error to its fail handler. */
  const pumpTurn = () => {
    for (const waiter of waiters.slice()) {
      try {
        if (waiter.step() === true) waiters.splice(waiters.indexOf(waiter), 1);
      } catch (error) {
        waiters.splice(waiters.indexOf(waiter), 1);
        if (waiter.fail) waiter.fail(error);
        else throw error;
      }
    }
  };
  /** Runs every waiter's step until it finishes, like the event loop's pumpIo. */
  const pump = async (limit = 50) => {
    for (let turn = 0; turn < limit; turn++) {
      pumpTurn();
      await Promise.resolve();
      if (!waiters.some((waiter) => waiter.ref || waiter.subscriptions?.().length)) return;
    }
    throw new Error("waiters did not finish");
  };
  return { module, process, internal, waiters, pump, pumpTurn, ipc: modules.child_ipc as { open(target: EventEmitter, ends: { input: number; output: number; serialization: "json" | "advanced" }, childSide?: boolean): { connected: boolean; send(message: unknown, handle?: unknown, options?: unknown, callback?: unknown): boolean; disconnect(): void; close(): void; ref(): unknown; unref(): unknown } } };
}
