/** `--cwd` and preloads are for the program. Its workers don't enter the folder again nor run the preloads, wherever the options come from. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const folder = mkdtempSync(join(tmpdir(), "worker-program-options-"));
mkdirSync(join(folder, "s"));
function put(file: string, text: string) {
  writeFileSync(join(folder, "s", file), text);
}
put("dep.mjs", `import { isMainThread } from "node:worker_threads"; console.log("preload in the", isMainThread ? "program" : "worker");`);
put("dep.cjs", `console.log("required in the", require("node:worker_threads").isMainThread ? "program" : "worker");`);
put("prog.ts", `
  import { Worker as Thread } from "node:worker_threads";
  const { promise, resolve } = Promise.withResolvers<void>();
  new Thread(new URL("./thread.ts", import.meta.url)).on("error", error => console.log("error", error.message)).on("exit", code => { console.log("exit", code); resolve(); });
  await promise;
  const web = new Worker(new URL("./web.ts", import.meta.url).href);
  web.onmessage = event => console.log("web worker", event.data);
`);
const state = `process.cwd().split("/").at(-1), process.execArgv.join(" ")`;
put("thread.ts", `console.log("thread", ${state});`);
put("web.ts", `postMessage([${state}].join(" "));`);

async function run(title: string, cwd: string, args: readonly string[], options = "") {
  console.log(title);
  const child = Bun.spawn([process.execPath, ...args, "prog.ts"], {
    cwd: join(folder, cwd), env: { ...process.env, NO_COLOR: "1", BUN_OPTIONS: options }, stdin: "ignore", stdout: "pipe", stderr: "pipe",
  });
  const [said, errors, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
  console.log((said + errors).trim().replaceAll(/^/gm, "  ").replaceAll(folder, "~"));
  console.log("  ends:", code);
}

await run("arguments", ".", ["--cwd=s", "--preload=./dep.mjs"]);
await run("BUN_OPTIONS with a folder", ".", [], "--cwd=s");
await run("BUN_OPTIONS with a preload", "s", [], "--preload=./dep.mjs");
await run("BUN_OPTIONS with both", ".", [], "--cwd=s --import=./dep.mjs");
await run("-r", "s", ["-r", "./dep.cjs"]);
await run("BUN_OPTIONS with -r", "s", [], "-r ./dep.cjs");
rmSync(folder, { recursive: true });
