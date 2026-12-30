import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

interface StackFrame {
  name: string;
  file: string;
  line: number;
  column: number;
}

const source = readFileSync(new URL("../crates/bunwasm-runtime/src/js/inspect.js", import.meta.url), "utf8");

function inspector(hooks: object = {}) {
  const factory: (internal: object) => {
    parseStack(stack: unknown): StackFrame[];
    formatError(error: unknown): string;
  } = runInNewContext(source, {}, { filename: "bun-wasm:inspect" });
  return factory({ primordials: { Boolean }, native: { preparedSourceName: () => undefined }, ...hooks });
}

// Retained dev failure stack from the 3cd/c276 JSC attempt, not the lost triggering stack.
const retainedStack = `parseJscFrameLine@bun-wasm:inspect:1412:29
parseStack@bun-wasm:inspect:1390:35
formatStack@bun-wasm:stack_trace:1:2215
getStack@/home/user/node_modules/next/dist/compiled/send/index.js:7:3587
depd@/home/user/node_modules/next/dist/compiled/send/index.js:7:878
809@/home/user/node_modules/next/dist/compiled/send/index.js:41:16
__nccwpck_require__@/home/user/node_modules/next/dist/compiled/send/index.js:70:34022
744@/home/user/node_modules/next/dist/compiled/send/index.js:59:11
__nccwpck_require__@/home/user/node_modules/next/dist/compiled/send/index.js:70:34022
@/home/user/node_modules/next/dist/compiled/send/index.js:70:34212
__bunwasm_cjs__@/home/user/node_modules/next/dist/compiled/send/index.js:70:34236
evaluateModule@bun-wasm:bootstrap:604:22
loadModule@bun-wasm:bootstrap:570:21
requireFrom@bun-wasm:bootstrap:632:22
__bunwasm_cjs__@/home/user/node_modules/next/dist/server/serve-static.js:27:61
evaluateModule@bun-wasm:bootstrap:604:22
loadModule@bun-wasm:bootstrap:570:21
requireFrom@bun-wasm:bootstrap:632:22
__bunwasm_cjs__@/home/user/node_modules/next/dist/server/lib/router-server.js:18:29
evaluateModule@bun-wasm:bootstrap:604:22
loadModule@bun-wasm:bootstrap:570:21
requireFrom@bun-wasm:bootstrap:632:22
__bunwasm_cjs__@/home/user/node_modules/next/dist/server/lib/start-server.js:39:30
evaluateModule@bun-wasm:bootstrap:604:22
runMain@bun-wasm:bootstrap:712:21`;

test(`parses retained JSC frames without an ambient native binding`, () => {
  const frames = inspector().parseStack(retainedStack);
  expect(frames).toHaveLength(11);
  expect(frames[0]).toEqual({
    name: "getStack", file: "/home/user/node_modules/next/dist/compiled/send/index.js", line: 7, column: 3587,
  });
  expect(frames.map(frame => frame.name)).toEqual([
    "getStack", "depd", "809", "__nccwpck_require__", "744", "__nccwpck_require__", "<anonymous>", "", "", "", "",
  ]);
});

test(`retains generated function frames without a source position`, () => {
  expect(inspector().parseStack("sloppyNamed@\nasyncLeaf@\nforEach@[native code]"))
    .toEqual([
      { name: "sloppyNamed", file: "<eval>", line: 0, column: 0 },
      { name: "asyncLeaf", file: "<eval>", line: 0, column: 0 },
    ]);
});

for (const generated of [false, true]) {
  test(`JSC-style source mapping preserves the ${generated ? "prepared" : "ordinary"} frame contract`, () => {
    const rawFile = "/prepared/module.js";
    const file = "/home/user/source.ts";
    const mappings: unknown[][] = [];
    const lookups: unknown[][] = [];
    const parsed = inspector({
      primordials: { Boolean },
      native: { engine: "host", preparedSourceName: (name: string) => generated && name === rawFile ? file : undefined },
      displayName: () => file,
      mapPosition: (...args: unknown[]) => { mappings.push(args); return [17, 9]; },
      getSourceLine: (...args: unknown[]) => { lookups.push(args); return "  invoke("; },
    }).parseStack(`run@${rawFile}:2:3`);
    expect(parsed).toEqual([{ name: "run", file, line: 17, column: generated ? 9 : 3 }]);
    expect(mappings).toEqual([[generated ? rawFile : file, 2, 3]]);
    expect(lookups).toEqual(generated ? [] : [[file, 17]]);
  });
}

test("a host column rule reads the line in place, and hot-run modules read their text", () => {
  const rules: unknown[][] = [];
  const lookups: unknown[][] = [];
  const hooks = {
    sourceColumn: (...args: unknown[]) => { rules.push(args); return 4; },
    getSourceLine: (...args: unknown[]) => { lookups.push(args); return "  invoke("; },
  };
  expect(inspector(hooks).parseStack("run@/index.js:17:9")).toEqual([{ name: "run", file: "/index.js", line: 17, column: 4 }]);
  expect(inspector(hooks).parseStack("fail@/index.js:5:9")[0]?.column).toBe(4);
  expect(rules).toEqual([["/index.js", 17, 9], ["/index.js", 5, 9]]);
  expect(lookups).toEqual([]);
  const hot = "bunwasm:hot:1:/index.js";
  expect(inspector(hooks).parseStack(`run@${hot}:17:9`)[0]?.column).toBe(3);
  expect(lookups).toEqual([[hot, 17]]);
  expect(rules).toHaveLength(2);
});

test("formatting retains the original application exception and parsed frames", () => {
  const error = new Error("original application failure");
  error.name = "TypeError";
  error.stack = retainedStack;
  const formatted = inspector().formatError(error);
  expect(formatted).toContain("TypeError: original application failure");
  expect(formatted).toContain("at getStack (/home/user/node_modules/next/dist/compiled/send/index.js:7:3587)");
  expect(formatted).not.toContain("native is not defined");
  expect(formatted).not.toContain("bun-wasm:inspect");
  expect(error.message).toBe("original application failure");
  expect(error.stack).toBe(retainedStack);
});

const firefoxStack = `fail@/index.js:5:9
async*__bunwasm_cjs__@/index.js:7:1
callModuleWrapper@bun-wasm:bootstrap:615:22
`;

// What Bun prints for the same program is in the fixture `errors-rejection`.
test("a Firefox stack ends at the module that started the turn, and names a construction by its callee", () => {
  const stack = inspector({ getSourceLine: () => '  throw new Error("async failure");' });
  expect(stack.parseStack(firefoxStack)).toEqual([{ name: "fail", file: "/index.js", line: 5, column: 13 }]);
  expect(stack.parseStack("    at fail (/index.js:5:9)")).toEqual([{ name: "fail", file: "/index.js", line: 5, column: 9 }]);
});

test("a Firefox stack keeps the functions that await the failed one, and no name that Firefox made up", () => {
  const text = "leaf@/index.js:2:1\nouter/<@/index.js:3:1\nasync*parent@/index.js:4:1\nplain@/index.js:5:1\nsetTimeout handler*later@/index.js:6:1\n";
  expect(inspector({ getSourceLine: () => "call();" }).parseStack(text)).toEqual([
    { name: "leaf", file: "/index.js", line: 2, column: 1 },
    { name: "<anonymous>", file: "/index.js", line: 3, column: 1 },
    { name: "async parent", file: "/index.js", line: 4, column: 1 },
  ]);
});

test("the mark of a runtime's frame in Firefox goes to the function that called it", () => {
  const text = "readFile@bun-wasm:node_fs:1:1\nasync*readFile@bun-wasm:node_fs:2:1\nload@/index.js:4:1\nmain@/index.js:5:1\n";
  expect(inspector({ getSourceLine: () => "call();" }).parseStack(text)).toEqual([{ name: "async load", file: "/index.js", line: 4, column: 1 }]);
});

test("a Safari stack leaves out the runtime's marked functions and what has neither name nor file, and no function of the program", () => {
  const hooks = { getSourceLine: () => "call();", runtimeFrameMark: "__bunwasm_runtime__", tickPassFrame: "processTicksAndRejections (native:7:39)" };
  const names = (text: string, more: object = {}) => inspector({ ...hooks, ...more }).parseStack(text).map(({ name }) => name);
  expect(names("@\nparse@\nmain@/index.js:3:1\n__bunwasm_runtime__runMain@\n@\n")).toEqual(["parse", "main"]);
  expect(names("fail@/esm.js:4:1\nreportFailure@\nrunTimers@\n__bunwasm_runtime__runTimers@\n")).toEqual(["fail", "reportFailure", "runTimers"]);
  expect(names("explode@\n__bunwasm_cjs__@\n__bunwasm_runtime__evaluateModule@\n")).toEqual(["explode", ""]);
  expect(names("fetch@/index.js:3:1\n__bunwasm_runtime__respondToRequest@\nasync __bunwasm_runtime__run@\nasync parent@\n")).toEqual(["fetch", "async parent"]);
  expect(names("later@\n__bunwasm_runtime__runInContext@\n__bunwasm_runtime__processTicksAndRejections@\n")).toEqual(["later", "processTicksAndRejections"]);
  expect(names("later@\n__bunwasm_runtime__runInContext@\n", { showRuntimeFrames: () => true })).toEqual(["later", "runInContext"]);
});
