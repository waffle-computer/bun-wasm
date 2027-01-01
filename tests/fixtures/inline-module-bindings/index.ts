import { Worker as Thread } from "node:worker_threads";

// Every column runs the same source in a fresh process. Use the process builtin
// for the result so a declaration of require can't change the test transport.
const modes = ["-e", "-p", "eval", "Blob", "File", "Blob+preload", "File+preload"] as const;
type Mode = typeof modes[number];
type Row = { label: string; setup: string; value: string };
const rows: Row[] = [];
const forms = [
  ["script", ""],
  ["export", "export {};"],
  ["await", "await 1;"],
  ["both", "export const flag = 1; await 1;"],
] as const;
const umd = `(function(root, init) {
  if (typeof exports === "object" && typeof module !== "undefined") init(exports);
  else init(root.Lib = {});
})(globalThis, lib => { lib.v = 3; });`;

for (const [form, suffix] of forms) {
  const add = (label: string, setup: string, value: string) => {
    rows.push({ label: form + " " + label, setup: setup + "\n" + suffix, value });
  };
  add("plain", "", "2 + 3");
  add("names", "", '[typeof module, typeof exports, typeof require].join("/")');
  add("UMD", umd, 'globalThis.Lib?.v ?? (this === module.exports && exports.v)');
  add("var module", "var module = module || { id: 'local' };", "module.id");
  add("var module.exports", "var module = { exports: {} }; module.exports.a = 1;", "module.exports.a");
  add("var exports", "var exports = {}; exports.a = 1;", "exports.a");
  add("var loop", "for (var module of [1, 2]) {}", "module");
  for (const name of ["module", "exports", "require"]) {
    add("var " + name + " bare", "var " + name + ";", "typeof " + name);
    add("var " + name + " value", "var " + name + " = 7;", name);
    add("let " + name, "let " + name + " = 8;", name);
    add("function " + name, "function " + name + "() { return 9; }", name + "()");
    add("class " + name, "class " + name + " { static n = 10; }", name + ".n");
  }
}

async function cli(option: string, code: string) {
  const child = Bun.spawn([process.execPath, option, code], { stdout: "pipe", stderr: "pipe" });
  const [status, out, err] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()]);
  if (status || err) return "error:" + status;
  return out.trim();
}

async function thread(code: string) {
  const worker = new Thread(code, { eval: true });
  let output = "missing";
  worker.on("message", value => { output = String(value); });
  worker.on("error", error => { output = error.name; });
  const status = await new Promise<number>(resolve => worker.once("exit", resolve));
  return status ? "error:" + status : output;
}

async function web(code: string, mode: Mode) {
  const object = mode.startsWith("File") ? new File([code], "bundle.js") : new Blob([code], { type: "text/plain" });
  const url = URL.createObjectURL(object);
  try {
    const worker = new Worker(url, { preload: mode.endsWith("+preload") ? ["./preload.ts"] : [] });
    let output = "missing";
    worker.onmessage = event => { output = String(event.data); };
    worker.onerror = () => { output = "error"; };
    const status = await new Promise<number>(resolve => worker.addEventListener("close", e => resolve(e.code)));
    return status ? "error:" + status : output;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function run({ setup, value }: Row, mode: Mode) {
  const body = setup + "\n";
  if (mode === "-p") return cli(mode, body + "(" + value + ")");
  if (mode === "-e") return cli(mode, body + "console.log(" + value + ")");
  if (mode === "eval") return thread(body + 'process.getBuiltinModule("node:worker_threads").parentPort.postMessage(' + value + ")");
  const check = mode.endsWith("+preload") ? 'if (!globalThis.preloaded) throw new Error("missing preload");' : "";
  return web(body + check + "postMessage(" + value + ")", mode);
}

const results = rows.map(() => new Array<string>(modes.length));
const todo = rows.flatMap((row, i) => modes.map((mode, j) => ({ row, mode, i, j }))).values();
async function work() {
  for (const { row, mode, i, j } of todo) results[i][j] = await run(row, mode);
}
await Promise.all(Array.from({ length: 4 }, work));
console.log("entry | " + modes.join(" | "));
for (const [i, row] of rows.entries()) console.log(row.label + " | " + results[i].join(" | "));
