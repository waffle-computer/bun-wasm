import { Worker as Thread } from "node:worker_threads";
import assert from "node:assert/strict";

const kinds = ["eval", "data", "web data", "web blob"] as const;
type Kind = typeof kinds[number];

async function run(kind: Kind, source: string, object = kind === "web blob" ? new Blob([source]) : undefined) {
  const blob = object && URL.createObjectURL(object);
  const url = () => new URL("data:text/javascript," + encodeURIComponent(source));
  let message: unknown;
  try {
    if (kind === "eval" || kind === "data") {
      const worker = kind === "eval" ? new Thread(source, { eval: true }) : new Thread(url());
      worker.on("message", value => { message = value; });
      worker.on("error", error => { message = error.name === "SyntaxError" ? error.name : error.stack; });
      await new Promise(resolve => worker.on("exit", resolve));
    } else {
      const worker = new Worker(blob ?? url());
      worker.onmessage = event => { message = event.data; };
      worker.onerror = event => { message = event.error?.name ?? event.message.split(":")[0]; };
      await new Promise(resolve => worker.addEventListener("close", resolve, { once: true }));
    }
    return message;
  } finally {
    if (blob) URL.revokeObjectURL(blob);
  }
}

console.log("strict", await run("eval", '"use strict"; require("worker_threads").parentPort.postMessage(require.main === module)'));
console.log("exports", await run("web blob", 'exports.a = 7; postMessage(module.exports.a)'));
console.log("File TS", await run("web blob", "", new File(["const f = <T>(x: T): T => x; postMessage(f(3))"], "a.ts")));
console.log("Blob TS", await run("web blob", "", new Blob(["postMessage(<any>3)"], { type: "application/typescript" })));
console.log("File JS", await run("web blob", "", new File(["let a = 5, b = 2, c = 1; postMessage(a < b > (c))"], "a.js", { type: "application/typescript" })));

const thrown = await run("eval", "/*" + "x".repeat(200 * 1024) + "*/\n\nfunction fail() { throw new Error('oops'); }\nfail();");
assert.match(String(thrown), /blob:.*:3:\d+/);
assert.match(String(thrown), /blob:.*:4:\d+/);
console.log("uncaught worker error");

for (const kind of kinds) {
  for (const size of [100 * 1024, 200 * 1024, 5 * 1024 ** 2]) {
    const source = `const data = "${"x".repeat(size)}";
const name = process.argv[1];
function here() { const holder = {}; Error.captureStackTrace(holder); return holder.stack; }
const trace = here();
const origin = name === "[worker eval]" ? "blob:" : name;
require("node:worker_threads").parentPort.postMessage([data.length, trace.includes(origin), /:3:\\d+/.test(trace), /:4:\\d+/.test(trace)]);`;
    assert.deepEqual(await run(kind, source), [size, true, true, true]);
    console.log(kind, size);
  }
  assert.equal(await run(kind, "/*" + "x".repeat(200 * 1024) + "*/\nconst bad = ;"), "SyntaxError");
  console.log(kind, "syntax error");
}

// Only the web constructor accepts an object URL.
const blob = URL.createObjectURL(new Blob(["postMessage(1)"]));
try {
  assert.throws(() => new Thread(new URL(blob)), { code: "ERR_INVALID_URL_SCHEME" });
} finally {
  URL.revokeObjectURL(blob);
}
