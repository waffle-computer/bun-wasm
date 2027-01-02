import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";

// The runtime node:repl over native Bun's own transpiler and a separate global scope.
const source = fs.readFileSync(new URL("../crates/bunwasm-runtime/src/js/node_repl.ts", import.meta.url), "utf8");
const factorySource = new Bun.Transpiler({ loader: "ts" }).transformSync("globalThis.factory = " + source);

function session(terminal: boolean, cwd = process.cwd(), globals: object = {}) {
  const modes: boolean[] = [];
  const stdin = Object.assign(new EventEmitter(), { isTTY: terminal, pause() {}, setRawMode(raw: boolean) { modes.push(raw); } });
  let output = "";
  let errors = "";
  const streams = Object.assign(new EventEmitter(), {
    stdin,
    stdout: { isTTY: false, write: (chunk: string) => { output += chunk; } },
    stderr: { write: (chunk: string) => { errors += chunk; } },
  });
  const context = createContext({ ...globals, Bun, Promise, Symbol, Object, Reflect, Error, TextDecoder, TextEncoder, console });
  runInContext(factorySource, context);
  const repl = context.factory({
    primordials: { Boolean },
    require: (name: string) => name === "process" ? streams : EventEmitter,
    builtin: () => fs,
    makeRequire: createRequire,
    stackWithoutHeader(error: Error, stack: string) {
      const header = Error.prototype.toString.call(error);
      if (stack === header) return "";
      return stack.startsWith(header + "\n") ? stack.slice(header.length + 1) : stack;
    },
    native: { cwd: () => cwd, evalScript: (code: string) => runInContext(code, context, { displayErrors: false }) },
  });
  const server = repl.start();
  const exited = new Promise<void>(resolve => server.on("exit", resolve));
  return { stdin, modes, process: streams, context, server, exited, output: () => output, errors: () => errors };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test("piped input evaluates in order with persistent TypeScript declarations and top-level await", async () => {
  const repl = session(false);
  repl.stdin.emit("data", "1 + 2\nconst answer: number = 40\nanswer + 2\nawait Promise.resolve('awaited')\n`two\nlines`\n");
  repl.stdin.emit("end");
  await repl.exited;
  expect(repl.output()).toBe(["3", "40", "42", Bun.inspect("awaited"), Bun.inspect("two\nlines")].join("\n") + "\n");
  expect(repl.errors()).toBe("");
});

test("an open bracket or block comment continues; an unterminated string or regex is an error", async () => {
  const repl = session(false);
  repl.stdin.emit("data", "[1,\n2].length\n/* still\ncomment */ 7\n'broken\n/[/\n8\n");
  repl.stdin.emit("end");
  await repl.exited;
  expect(repl.output()).toBe("2\n7\n8\n");
  expect(repl.errors()).not.toBe("");
});

test("Ctrl+C stops waiting for a pending evaluation and later input still runs", async () => {
  const repl = session(true);
  repl.stdin.emit("data", "await new Promise(() => {})\r");
  await settle();
  repl.process.emit("SIGINT");
  repl.stdin.emit("data", "5 + 5\r");
  await settle();
  expect(repl.output()).toContain("10\r\n");
  expect(repl.output()).not.toContain("To exit");
  repl.server.close();
});

test("input queued after .exit never runs", async () => {
  const repl = session(false);
  repl.stdin.emit("data", ".exit\nglobalThis.touched = 7\n");
  await repl.exited;
  await settle();
  expect(Reflect.get(repl.context, "touched")).toBeUndefined();
});

test("terminal editing echoes, recalls history and redraws", async () => {
  const repl = session(true);
  repl.stdin.emit("data", "40 + 1\r\x1b[A\x7f2\r");
  await settle();
  expect(repl.output()).toContain("41\r\n");
  expect(repl.output()).toContain("42\r\n");
  repl.server.close();
});

test("a failing dot command reports its error and the REPL keeps going", async () => {
  const repl = session(false);
  repl.stdin.emit("data", ".save /nonexistent-bun-wasm-dir/history\n2 + 2\n.exit\n");
  await repl.exited;
  expect(repl.output()).toBe("4\n");
  expect(repl.errors()).toContain("nonexistent-bun-wasm-dir");
});

test("a terminal is in raw mode while the REPL runs and back in cooked mode after it closes", async () => {
  const repl = session(true);
  expect(repl.modes).toEqual([true]);
  repl.stdin.emit("data", ".exit\r");
  await repl.exited;
  expect(repl.modes).toEqual([true, false]);
  expect(session(false).modes).toEqual([]);
});

test("the REPL resolves builtins and relative modules from its initial directory", async () => {
  const dir = fs.mkdtempSync(join(tmpdir(), "bun-repl-"));
  try {
    fs.writeFileSync(join(dir, "local.cjs"), "module.exports = 73");
    const repl = session(false, dir);
    repl.stdin.emit("data", 'require("fs") === require("node:fs")\nrequire("./local.cjs")\n.exit\n');
    await repl.exited;
    expect(repl.errors()).toBe("");
    expect(repl.output()).toContain("true");
    expect(repl.output()).toContain("73");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("errors include the message once even with a frames-only JavaScriptCore stack", async () => {
  for (const stack of ["fn@repl:1", "Error: sentinel\n    at fn"]) {
    const repl = session(false);
    Reflect.set(repl.context, "failure", Object.assign(new Error("sentinel"), { stack }));
    repl.stdin.emit("data", "throw failure\n.exit\n");
    await repl.exited;
    expect(repl.errors().split("Error: sentinel")).toHaveLength(2);
    expect(repl.errors()).toContain("fn");
  }
});

test("starting a session preserves an existing require binding", async () => {
  const existing = () => 83;
  const repl = session(false, process.cwd(), { require: existing });
  expect(repl.context.require).toBe(existing);
  repl.server.close();
  await repl.exited;
});

test("a coded error replaces the plain stack header without repeating the message", async () => {
  const repl = session(false);
  const failure = Object.assign(new TypeError("missing input"), {
    toString: () => "TypeError [ERR_INPUT]: missing input",
    stack: "TypeError: missing input\n    at repl",
  });
  Reflect.set(repl.context, "failure", failure);
  repl.stdin.emit("data", "throw failure\n.exit\n");
  await repl.exited;
  expect(repl.errors()).toBe("TypeError [ERR_INPUT]: missing input\n    at repl\n");
});
