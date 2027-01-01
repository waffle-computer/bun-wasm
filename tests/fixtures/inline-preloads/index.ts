// A preload leaves inline code what it is: CommonJS keeps `module`, and what follows `-p` is printed.
// A worker's code comes from an address of any size, and may have types.
import { spawnSync } from "node:child_process";
import { Worker } from "node:worker_threads";

const PRELOAD = "./preload.ts";
function run(args: string[], input?: string) {
  const { status, stdout, stderr } = spawnSync(process.execPath, args, { encoding: "utf8", input });
  console.log(args.slice(2).join(" "), status, stdout.trim().split("\n"), stderr.trim());
}
for (const code of ["typeof module + typeof exports", "module.exports === exports", "this === exports", "require.main === module", "await 5", "typeof fs"]) {
  run(["--preload", PRELOAD, "-p", code]);
}
run(["--preload", PRELOAD, "-e", "console.log(typeof module, require.main === module)"]);
run(["--preload", PRELOAD, "-"], "console.log(typeof fs)");

function ended(worker: Worker) {
  const said: unknown[] = [];
  worker.on("message", message => said.push(message)).on("error", error => said.push(error.message));
  return new Promise<unknown[]>(resolve => worker.on("exit", code => resolve(said.concat(code))));
}
const large = `const n: number = 1; require("worker_threads").parentPort.postMessage([n, process.argv[1].length, typeof module]); // ${"x".repeat(300_000)}`;
console.log("base64", await ended(new Worker(new URL(`data:text/javascript;base64,${btoa(large)}`))));
console.log("escaped", await ended(new Worker(new URL(`data:text/javascript,${encodeURIComponent(large)}`))));
console.log("eval", await ended(new Worker(large, { eval: true })));
console.log("bad base64", (await ended(new Worker(new URL(`data:text/javascript;base64,${"@".repeat(200_000)}`)))).map(said => String(said).slice(0, 60)));
