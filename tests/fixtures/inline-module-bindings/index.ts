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

// Check all three names in one child. Repeated fresh Wasm memories can
// exhaust Chromium's allocator before it reclaims those of exited children.
const names = ["module", "exports", "require"];
const types = '[typeof module, typeof exports, typeof require].join("/")';
const vars = `
  var module, exports;
  const initial = [typeof module, typeof exports].join("/");
  var module = module || { id: "local" };
  const id = module.id;
  var exports = {}; exports.a = 1;
  var module = { exports: {} }; module.exports.b = 2;
  const b = module.exports.b;
  for (var module of [3, 4]) {}
  var require = n => n + 1;`;

for (const [form, suffix] of forms) {
  const add = (label: string, setup: string, value: string) => {
    rows.push({ label: form + " " + label, setup: setup + "\n" + suffix, value });
  };
  if (form === "script" || form === "export") add("plain", "", "2 + 3");
  add("UMD", umd, `[${types}, globalThis.Lib?.v ?? (this === module.exports && exports.v)].join(":")`);
  if (form !== "script" && form !== "both") continue;
  add("var", vars, '[initial, id, exports.a, b, module, require(4)].join(":")');
  add("var require bare", "var require;", "typeof require");
  add("let", "let module = 2, exports = 3, require = 4;", "module + exports + require");
  add("function", names.map((name, i) => `function ${name}() { return ${i + 1}; }`).join("\n"), "module() + exports() + require()");
  add("class", names.map((name, i) => `class ${name} { static n = ${i + 3}; }`).join("\n"), "module.n + exports.n + require.n");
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
