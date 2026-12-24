import { expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { fakeInotify, In, inotifyRecord } from "./inotify-fake";
import { resourceFrames } from "./resource-frame-source";
import { decode, poll } from "./spawn-runtime-proc-fixture";

// The shipped watcher and net.js's real waiters over an in-memory inotify. How the kernel itself
// watches files is covered by the browser suites.
interface Watcher extends EventEmitter {
  close(): void;
  ref(): Watcher;
  unref(): Watcher;
}
/** node:fs watch listener; `filename` follows the requested encoding. */
type Listener = (eventType: string, filename: string | Buffer | null) => void;
interface WatchModule {
  watch(path: string, listener: Listener): Watcher;
  watch(path: string, options?: unknown, listener?: Listener): Watcher;
}
type NodeError = Error & { code: string };

const directory = new URL("../crates/bunwasm-runtime/src/js/", import.meta.url);
const transpile = (name: string) => new Bun.Transpiler({ loader: "ts" }).transformSync(`globalThis.__factory = ${readFileSync(new URL(name, directory), "utf8")}`);
const watchSource = transpile("fs_watch.ts");
const pumpSource = transpile("io_pump.ts");
const netSource = readFileSync(new URL("net.js", directory), "utf8");

function fixture(options: Parameters<typeof fakeInotify>[0] = {}) {
  const kernel = fakeInotify(options);
  const polled: { subscriptions: [number, number][]; timeout: number | undefined }[] = [];
  const ticks: (() => void)[] = [];
  let net: unknown;
  const internal = {
    primordials: { Boolean },
    native: Object.assign(kernel.native, {
      procPoll(subscriptions: Uint8Array, timeout?: number) {
        polled.push({ subscriptions: decode(subscriptions), timeout });
        return 0;
      },
    }),
    nextTick: (callback: () => void) => { ticks.push(callback); },
    concatBytes: (parts: Uint8Array[]) => Buffer.concat(parts),
    web: { Request, Response, Headers },
    require(name: string): unknown {
      if (name === "events") return EventEmitter;
      if (name === "buffer") return { Buffer };
      if (name === "http_common") return {};
      if (name === "websocket") return { clientClass: () => class {} };
      if (name === "resource_frame") return resourceFrames();
      if (name === "poll") return poll;
      if (name === "io_pump") return runInNewContext(pumpSource)(internal);
      if (name === "net") return net ??= runInNewContext(netSource, { Uint8Array, ArrayBuffer, DataView, URL, TextEncoder })(internal);
      throw new Error(`Unexpected module ${name}`);
    },
    // net.js installs these.
    pumpIo: undefined as unknown as () => boolean,
    ioPending: undefined as unknown as () => number,
    ioWait: undefined as unknown as (timeout: number) => boolean,
    addIoWaiter: undefined as unknown as (waiter: { ref?: boolean; step(): unknown; fail?(error: unknown): void }) => unknown,
  };
  internal.require("net");
  const module: WatchModule = runInNewContext(watchSource, { AbortSignal })(internal)({
    statSync: () => ({}), toPath: (path: string) => path, absolute: (path: string) => path,
  });
  return {
    watch: module.watch.bind(module) as WatchModule["watch"], kernel, internal, polled,
    pump: () => internal.pumpIo(),
    pending: () => internal.ioPending(),
    runTicks() { while (ticks.length > 0) ticks.shift()!(); },
    /** A watcher that writes what it hears to `seen` under `label`. */
    listen(seen: string[], label: string, path: string, settings?: unknown) {
      return module.watch(path, settings, (type, name) => seen.push(`${label} ${type} ${String(name)}`))
        .on("error", (error: NodeError) => seen.push(`${label} error ${error.code}`))
        .on("close", () => seen.push(`${label} close`)) as Watcher;
    },
  };
}

test("all watches of a process share one descriptor, which closes with the last of them", () => {
  const { watch, kernel, runTicks } = fixture();
  const watchers = ["/a", "/b", "/c"].map(path => watch(path));
  expect(kernel.traffic).toMatchObject({ opens: 1, adds: 3 });
  watchers[0]!.close();
  watchers[1]!.close();
  expect(kernel.isOpen()).toBe(true);
  watchers[2]!.close();
  runTicks();
  expect(kernel.isOpen()).toBe(false);
  // And the next one opens another.
  watch("/a").close();
  expect(kernel.traffic).toMatchObject({ opens: 2, closes: 2 });
});

test("a watch asks for changes, renames and the end of the file, and for the whole tree only when recursive", () => {
  const { watch, kernel } = fixture();
  const flat = watch("/flat"), tree = watch("/tree", { recursive: true });
  const wanted = In.MODIFY | In.ATTRIB | In.CREATE | In.DELETE | In.MOVED_FROM | In.MOVED_TO | In.DELETE_SELF | In.MOVE_SELF;
  const [first, second] = kernel.watches();
  expect(first).toMatchObject({ file: "/flat", mask: wanted | In.MASK_ADD });
  expect(second).toMatchObject({ file: "/tree", mask: wanted | In.MASK_ADD | In.RECURSIVE });
  flat.close();
  tree.close();
});

test("an idle turn costs one read, however many files are watched", () => {
  const { watch, kernel, pump } = fixture();
  const watchers = Array.from({ length: 2000 }, (_, index) => watch(`/app/${index}`));
  const before = kernel.traffic.reads;
  for (let turn = 0; turn < 10; turn++) expect(pump()).toBe(false);
  expect(kernel.traffic.reads - before).toBe(10);
  for (const watcher of watchers) watcher.close();
});

for (const [name, mask, type] of [
  ["a write", In.MODIFY, "change"], ["new attributes", In.ATTRIB, "change"], ["a new file", In.CREATE, "rename"],
  ["a removed file", In.DELETE, "rename"], ["a name that went", In.MOVED_FROM, "rename"], ["a name that came", In.MOVED_TO, "rename"],
] as const) {
  test(`${name} is reported as ${type}`, () => {
    const { listen, kernel, pump } = fixture();
    const seen: string[] = [];
    const watcher = listen(seen, "a", "/app");
    kernel.happen("/app", [mask, "page.ts"]);
    expect(pump()).toBe(true);
    expect(seen).toEqual([`a ${type} page.ts`]);
    expect(pump()).toBe(false);
    watcher.close();
  });
}

test("one step takes every record of every read, in order", () => {
  const { listen, kernel, pump } = fixture();
  const seen: string[] = [];
  const watcher = listen(seen, "a", "/app");
  kernel.happen("/app", [In.CREATE, "one"], [In.MODIFY, "one"]);
  kernel.happen("/app", [In.DELETE, "a name of sixteen"], [In.MODIFY]);
  expect(pump()).toBe(true);
  expect(seen).toEqual(["a rename one", "a change one", "a rename a name of sixteen", "a change app"]);
  watcher.close();
});

test("names honor the encoding, and the watched file itself is reported by its last name", () => {
  const { watch, kernel, pump } = fixture();
  const seen: unknown[] = [];
  const watchers = [{ encoding: "buffer" }, "hex", undefined].map((settings, index) =>
    watch(`/dir/${index}`, settings, (_type, name) => seen.push(name)));
  for (const index of [0, 1, 2]) kernel.happen(`/dir/${index}`, [In.MODIFY, "é"], [In.ATTRIB]);
  pump();
  expect(seen).toEqual([Buffer.from("é"), Buffer.from("0"), "c3a9", "31", "é", "2"]);
  for (const watcher of watchers) watcher.close();
});

test("only a recursive watcher hears of files below the first level, also when both watch one directory", () => {
  const { listen, kernel, pump } = fixture();
  const seen: string[] = [];
  const flat = listen(seen, "flat", "/app"), tree = listen(seen, "tree", "/app", { recursive: true });
  expect(kernel.watches()).toHaveLength(1);
  kernel.happen("/app", [In.MODIFY, "top.ts"], [In.MODIFY, "src/deep.ts"]);
  pump();
  expect(seen).toEqual(["flat change top.ts", "tree change top.ts", "tree change src/deep.ts"]);
  flat.close();
  tree.close();
});

test("two names of one file share its watch until the last watcher closes", () => {
  const { listen, kernel, pump } = fixture({ fileOf: path => path === "/link" ? "/file" : path });
  const seen: string[] = [];
  const other = listen([], "other", "/other");
  const file = listen(seen, "file", "/file"), link = listen(seen, "link", "/link");
  expect(kernel.watches().map(watch => watch.file)).toEqual(["/other", "/file"]);
  kernel.happen("/file", [In.MODIFY]);
  pump();
  expect(seen).toEqual(["file change file", "link change link"]);
  file.close();
  expect(kernel.traffic.removes).toBe(0);
  link.close();
  expect(kernel.traffic.removes).toBe(1);
  // The kernel says that the removed watch has ended, and nobody is told.
  pump();
  expect(seen).toEqual(["file change file", "link change link"]);
  other.close();
});

test("a watcher hears nothing from before it was made, and the ones before it still do", () => {
  const { listen, kernel, pump, runTicks } = fixture();
  const seen: string[] = [];
  const first = listen(seen, "first", "/app");
  kernel.happen("/app", [In.MODIFY, "early"]);
  const second = listen(seen, "second", "/app");
  expect(seen).toEqual([]);
  runTicks();
  expect(seen).toEqual(["first change early"]);
  kernel.happen("/app", [In.MODIFY, "late"]);
  pump();
  expect(seen).toEqual(["first change early", "first change late", "second change late"]);
  first.close();
  second.close();
});

for (const [call, errno, code, nodeErrno] of [
  ["add", 44, "ENOENT", -2], ["add", 51, "ENOSPC", -28], ["add", 2, "EACCES", -13], ["open", 33, "EMFILE", -24],
] as const) {
  test(`${code} from the kernel's ${call} is thrown and leaves nothing open`, () => {
    const { watch, kernel, pending } = fixture();
    kernel.refuse(call, errno);
    expect(() => watch("/missing")).toThrow(expect.objectContaining({ code, errno: nodeErrno, syscall: "watch", path: "/missing", filename: "/missing" }));
    expect(kernel.isOpen()).toBe(false);
    expect(pending()).toBe(0);
  });
}

test("a refused watch leaves the others as they are", () => {
  const { listen, watch, kernel, pump } = fixture();
  const seen: string[] = [];
  const watcher = listen(seen, "a", "/app");
  kernel.refuse("add", 44);
  expect(() => watch("/missing")).toThrow("ENOENT");
  kernel.happen("/app", [In.MODIFY, "x"]);
  pump();
  expect(seen).toEqual(["a change x"]);
  watcher.close();
});

test("persistent, ref and unref decide whether the watch keeps the loop alive", () => {
  const { watch, pending } = fixture();
  const weak = watch("/weak", { persistent: false });
  expect(pending()).toBe(0);
  weak.ref().ref();
  expect(pending()).toBe(1);
  const strong = watch("/strong");
  weak.unref();
  expect(pending()).toBe(1);
  strong.unref().unref();
  expect(pending()).toBe(0);
  strong.ref();
  strong.close();
  strong.ref();
  expect(pending()).toBe(0);
  weak.close();
});

test("a loop that sleeps itself waits for the shared descriptor, and one that belongs to the host looks at it", () => {
  const { watch, internal, polled, pump } = fixture();
  const watcher = watch("/app");
  expect(internal.ioWait(250)).toBe(true);
  expect(polled).toEqual([{ subscriptions: [[0, 40]], timeout: 250 }]);
  Object.assign(internal, { ioBeginPump: () => true, ioEndPump() {} });
  expect(pump()).toBe(false);
  expect(polled.at(-1)).toEqual({ subscriptions: [[0, 40]], timeout: 0 });
  watcher.close();
});

test("close is told once, on a later tick, and nothing is heard after it", () => {
  const { listen, kernel, pump, runTicks } = fixture();
  const seen: string[] = [];
  const watcher = listen(seen, "a", "/app"), other = listen(seen, "b", "/app");
  kernel.happen("/app", [In.MODIFY, "x"]);
  watcher.close();
  watcher.close();
  expect(seen).toEqual([]);
  runTicks();
  expect(seen).toEqual(["a close"]);
  pump();
  expect(seen).toEqual(["a close", "b change x"]);
  other.close();
});

test("an abort signal closes before or after registration, and its listener goes with the watcher", () => {
  const { listen, kernel, runTicks } = fixture();
  const seen: string[] = [];
  const controller = new AbortController();
  listen(seen, "later", "/app", { signal: controller.signal });
  controller.abort();
  runTicks();
  listen(seen, "before", "/app", { signal: controller.signal });
  runTicks();
  expect(seen).toEqual(["later close", "before close"]);
  expect(kernel.isOpen()).toBe(false);
  let removed = 0;
  const live = new AbortController();
  const remove = live.signal.removeEventListener.bind(live.signal);
  live.signal.removeEventListener = (...args: Parameters<typeof remove>) => { removed++; remove(...args); };
  listen(seen, "closed", "/app", { signal: live.signal }).close();
  expect(removed).toBe(1);
});

test("a deleted file is reported as rename, and its watcher stays until it is closed, as in Node", () => {
  const { listen, kernel, pump, pending, runTicks } = fixture();
  const seen: string[] = [];
  const watcher = listen(seen, "a", "/app/file");
  kernel.vanish("/app/file");
  pump();
  expect(seen).toEqual(["a rename file"]);
  expect(pending()).toBe(1);
  watcher.close();
  runTicks();
  expect(seen).toEqual(["a rename file", "a close"]);
  expect(kernel.isOpen()).toBe(false);
});

for (const [name, code, answer] of [
  ["lost events", "EOVERFLOW", inotifyRecord(-1, In.OVERFLOW)], ["a failed read", "EIO", -29],
] as const) {
  test(`${name} end every watcher with ${code}, but none that an error handler makes`, () => {
    const { listen, watch, kernel, pump, runTicks } = fixture();
    const seen: string[] = [];
    let again: Watcher | undefined;
    listen(seen, "a", "/a").once("error", () => { again = listen(seen, "again", "/b"); });
    listen(seen, "b", "/b");
    kernel.answer(answer);
    expect(pump()).toBe(true);
    runTicks();
    expect(seen).toEqual([`a error ${code}`, `b error ${code}`, "a close", "b close"]);
    kernel.happen("/b", [In.MODIFY, "x"]);
    pump();
    expect(seen.at(-1)).toBe("again change x");
    again!.close();
    watch("/a").close();
  });
}

test("an error that no listener takes leaves the pump, and the others are told on the next tick", () => {
  const { listen, watch, kernel, pump, runTicks } = fixture();
  const seen: string[] = [];
  watch("/a");
  listen(seen, "b", "/b");
  kernel.answer(-29);
  expect(pump).toThrow(expect.objectContaining({ code: "EIO", syscall: "watch", path: "/a" }));
  runTicks();
  expect(seen).toEqual(["b error EIO", "b close"]);
  expect(kernel.isOpen()).toBe(false);
});

test("what a change listener throws becomes the watcher's error, and the others still hear the change", () => {
  const { watch, listen, kernel, pump, runTicks } = fixture();
  const seen: string[] = [];
  const thrown = new Error("listener");
  watch("/app", () => { throw thrown; }).on("error", error => seen.push(`bad ${error === thrown}`)).on("close", () => seen.push("bad close"));
  const good = listen(seen, "good", "/app");
  kernel.happen("/app", [In.MODIFY, "x"]);
  pump();
  runTicks();
  expect(seen).toEqual(["bad true", "good change x", "bad close"]);
  good.close();
});

test("a listener that closes another watcher keeps it from hearing the same change", () => {
  const { watch, listen, kernel, pump, runTicks } = fixture();
  const seen: string[] = [];
  let other: Watcher | undefined;
  const watcher = watch("/app", () => { seen.push("first"); other!.close(); });
  other = listen(seen, "other", "/app");
  kernel.happen("/app", [In.MODIFY, "x"]);
  pump();
  runTicks();
  expect(seen).toEqual(["first", "other close"]);
  watcher.close();
});

test("a listener that runs the loop itself gets each change once", () => {
  const { watch, kernel, pump } = fixture();
  const seen: string[] = [];
  const watcher = watch("/app", (_type, name) => {
    seen.push(`start ${String(name)}`);
    if (name === "one") pump();
    seen.push(`end ${String(name)}`);
  });
  kernel.happen("/app", [In.MODIFY, "one"], [In.MODIFY, "two"]);
  pump();
  expect(seen).toEqual(["start one", "start two", "end two", "end one"]);
  watcher.close();
});

test("a change that was there before the turn is told ahead of a request in it", () => {
  const { listen, kernel, internal, pump } = fixture();
  const seen: string[] = [];
  internal.addIoWaiter({ ref: true, step() { seen.push("request"); return true; } });
  const watcher = listen(seen, "a", "/app");
  kernel.happen("/app", [In.MODIFY, "page.ts"]);
  pump();
  expect(seen).toEqual(["a change page.ts", "request"]);
  watcher.close();
});

test("an invalid listener throws before anything is opened, and one that cannot be added closes its watch", () => {
  const { watch, kernel, pending } = fixture();
  expect(() => watch("/app", {}, 7 as unknown as Listener)).toThrow(expect.objectContaining({ code: "ERR_INVALID_ARG_TYPE" }));
  expect(kernel.traffic.opens).toBe(0);
  const signal = new AbortController().signal;
  signal.addEventListener = () => { throw new Error("signal"); };
  expect(() => watch("/app", { signal })).toThrow("signal");
  expect(kernel.isOpen()).toBe(false);
  expect(pending()).toBe(0);
});
