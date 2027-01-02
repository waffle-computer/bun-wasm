import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInContext } from "node:vm";
import { eventTargetSource } from "./event-target-source";
import * as path from "node:path";
import { poll } from "./spawn-runtime-proc-fixture";

// Tests here start real processes or browsers. The limit only catches a hang.
setDefaultTimeout(120_000);

const source = new Bun.Transpiler({ loader: "ts" }).transformSync(`globalThis.factory = ${readFileSync(
  new URL("../crates/bunwasm-runtime/src/js/worker_threads.ts", import.meta.url), "utf8")}`);

function workerModule(env: Record<string, string> = {}, execArgv: string[] = [], execPath = "bun") {
  const target = eventTargetSource({ structuredClone });
  const preloads: string[] = [];
  const launches: { argv: string[]; env: Record<string, string> }[] = [];
  const stop = new Error("captured spawn");
  const process = { env: { ...env }, execArgv, execPath, cwd: () => "/" };
  const warningFlags: unknown[][] = [];
  let port: unknown;
  const modules = {
    process, path, events: target.events, structured_clone: { structuredClone }, net: {}, poll,
    process_warning: { configure(target: unknown, argv: string[]) { expect(target).toBe(process); warningFlags.push(argv.slice()); } },
    worker_codec: { create: () => ({ wait: () => null, prepare: ([data, environment]: unknown[]) => ({ graph: { nodes: [data, environment] }, commit() {}, abort() {} }), decode: () => [null, [], port] }) },
    spawn: { spawnWorker(argv: string[], options: { env: Record<string, string> }) { launches.push({ argv, env: options.env }); throw stop; } },
    worker_channel: { open: () => ({ send() {}, take: () => ({ kind: "start" }) }) },
  };
  const internal = Object.assign(target.internal, {
    native: { procAdopt: () => 0 }, realTimers: { setImmediate() {} }, messagePortRefs: new Set<object>(), addIoWaiter() {},
    require(name: string) { if (!(name in modules)) throw new Error(name); return Reflect.get(modules, name); },
    builtin: () => ({ createRequire: () => (name: string) => preloads.push(name) }),
  });
  const context = target.context;
  const implementation = runInContext(source, context)(internal);
  port = new implementation.MessageChannel().port1;
  function launch(options: object = {}, filename = "") {
    expect(() => new implementation.Worker(filename, { eval: true, ...options })).toThrow(stop);
    return launches[launches.length - 1]!;
  }
  return { process, preloads, launches, implementation, internal, context, launch, warningFlags };
}

test("what a worker starts with isn't in its arguments or its environment, however large it is", () => {
  const { launch, implementation } = workerModule(), large = "x".repeat(2 ** 20);
  implementation.setEnvironmentData("key", large);
  const { argv, env } = launch({ workerData: large }, large);
  expect(Math.max(...argv.concat(Object.values(env)).map(text => text.length))).toBeLessThan(1000);
});

test("a worker is told the limits it was started with", () => {
  const resourceLimits = { maxOldGenerationSizeMb: 32, stackSizeMb: 1 };
  const launch = workerModule().launch({ resourceLimits });
  expect(JSON.parse(launch.env.BUNWASM_WORKER_INIT!)).toMatchObject({ resourceLimits });
  expect(new Set(Object.keys(launch.env))).toEqual(new Set(Object.keys(workerModule().launch().env)));
});

const operandCases = [
  { execArgv: ["--require", "--conditions=not-a-condition"], conditions: [], preloads: ["--conditions=not-a-condition"] },
  { execArgv: ["--require", "--conditions"], conditions: [], preloads: ["--conditions"] },
  { execArgv: ["--conditions", "--require=unintended-module"], conditions: ["--conditions", "--require=unintended-module"], preloads: [] },
  { execArgv: ["--conditions", "--no-deprecation"], conditions: ["--conditions", "--no-deprecation"], preloads: [] },
  { execArgv: ["--conditions", "--no-warnings", "--conditions", "--expose-gc"], conditions: ["--conditions", "--no-warnings", "--conditions", "--expose-gc"], preloads: [] },
  { execArgv: ["--conditions=first", "-r", "preload", "--conditions", "second", "--require=last"], conditions: ["--conditions=first", "--conditions", "second"], preloads: ["preload", "last"] },
];
for (const { execArgv, conditions, preloads } of operandCases) {
  test(`worker launch and initialization agree on operands: ${execArgv.join(" ")}`, () => {
    const parent = workerModule();
    const launch = parent.launch({ execArgv, argv: ["--conditions=app-argument"] });
    expect(launch.argv).toEqual(["bun"].concat(conditions, ["-e", "", "--", "--conditions=app-argument"]));
    expect(launch.argv.every(arg => typeof arg === "string")).toBe(true);
    const child = workerModule({ ...launch.env, BUNWASM_WORKER_CONTROL: '{"input":12,"output":15}' });
    child.implementation.initialize();
    child.implementation.initialize();
    expect(child.process.execArgv).toEqual(execArgv);
    expect(child.preloads).toEqual(preloads);
    // A flag spelled as an operand (--conditions --no-deprecation) names a condition, not a flag.
    expect(child.warningFlags).toEqual([[]]);
    expect(Object.hasOwn(child.context, "gc")).toBe(false);
    expect(parent.process.execArgv).toEqual([]);
  });
}

test("file workers pass conditions before the -- file operand and leave application operands after the file", () => {
  const parent = workerModule();
  const launch = parent.launch({ eval: false, execArgv: ["--conditions", "vitest"], argv: ["--conditions=app"] }, "./vitest-worker.js");
  expect(launch.argv).toEqual(["bun", "--conditions", "vitest", "--", "/vitest-worker.js", "--conditions=app"]);
  expect(JSON.parse(launch.env.BUNWASM_WORKER_INIT!).argv).toEqual(["bun", "/vitest-worker.js", "--conditions=app"]);
});

// A process started as `node` reads every operand as a file, so `run` would name a module there.
test("file workers of a node-started process mark the file with -- rather than run", () => {
  const node = "/usr/bin/node";
  const parent = workerModule({}, [], node);
  const launch = parent.launch({ eval: false, execArgv: [] }, "./worker.cjs");
  expect(launch.argv).toEqual([node, "--", "/worker.cjs"]);
  expect(launch.argv).not.toContain("run");
  expect(JSON.parse(launch.env.BUNWASM_WORKER_INIT!).argv).toEqual([node, "/worker.cjs"]);
});

test("worker conditions inherit, explicitly replace and isolate parent and sibling execArgv", () => {
  const execArgv = ["--conditions=parent", "--conditions", "second"];
  const parent = workerModule({}, execArgv);
  const inherited = parent.launch();
  const empty = parent.launch({ execArgv: [] });
  const explicit = parent.launch({ execArgv: ["--conditions=child"] });
  expect(inherited.argv).toEqual(["bun"].concat(execArgv, ["-e", "", "--"]));
  expect(empty.argv).toEqual(["bun", "-e", "", "--"]);
  expect(explicit.argv).toEqual(["bun", "--conditions=child", "-e", "", "--"]);
  expect(JSON.parse(inherited.env.BUNWASM_WORKER_INIT!).execArgv).toEqual(execArgv);
  expect(JSON.parse(empty.env.BUNWASM_WORKER_INIT!).execArgv).toEqual([]);
  expect(parent.process.execArgv).toEqual(execArgv);
});

test("worker bootstrap applies real flags and preloads in order without consuming condition operands twice", () => {
  const parent = workerModule();
  const execArgv = ["--require", "first", "--conditions=custom", "--no-deprecation", "--no-warnings", "--expose-gc", "--require=second"];
  const child = workerModule({ ...parent.launch({ execArgv }).env, BUNWASM_WORKER_CONTROL: '{"input":12,"output":15}' });
  child.implementation.initialize();
  expect(child.preloads).toEqual(["first", "second"]);
  expect(child.process.execArgv).toEqual(execArgv);
  expect(child.warningFlags).toEqual([["--no-deprecation", "--no-warnings", "--expose-gc"]]);
  expect(Object.hasOwn(child.context, "gc")).toBe(true);
});

test("a worker that inherits the program's execArgv doesn't run its preloads again", () => {
  const execArgv = ["--require", "first", "--no-warnings"];
  const parent = workerModule({}, execArgv);
  const child = workerModule({ ...parent.launch().env, BUNWASM_WORKER_CONTROL: '{"input":12,"output":15}' });
  child.implementation.initialize();
  expect(child.preloads).toEqual([]);
  expect(child.process.execArgv).toEqual(execArgv);
  expect(child.warningFlags).toEqual([["--no-warnings"]]);
});

// Native Bun 1.4.4 starts each of these workers with its execArgv unchanged.
for (const execArgv of [["--inspect"], ["--conditions"], ["--require"], ["--conditions=valid", "--not-supported"], ["--enable-source-maps"]]) {
  test(`worker keeps flags it does not interpret, as Bun does: ${execArgv.join(" ")}`, () => {
    const parent = workerModule();
    const child = workerModule({ ...parent.launch({ execArgv }).env, BUNWASM_WORKER_CONTROL: '{"input":12,"output":15}' });
    child.implementation.initialize();
    expect(parent.launches).toHaveLength(1);
    expect(child.process.execArgv).toEqual(execArgv);
  });
}

test("a worker inherits CLI runtime flags such as --enable-source-maps", () => {
  const parent = workerModule({}, ["--enable-source-maps", "--max-old-space-size=100"]);
  const child = workerModule({ ...parent.launch({}).env, BUNWASM_WORKER_CONTROL: '{"input":12,"output":15}' });
  child.implementation.initialize();
  expect(child.process.execArgv).toEqual(["--enable-source-maps", "--max-old-space-size=100"]);
});
