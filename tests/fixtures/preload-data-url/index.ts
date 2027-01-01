/** `--import`, `--require` and `--preload` with a `data:` URL, as Node's own warnings tell people to write. */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const folder = mkdtempSync(join(tmpdir(), "preload-data-url-"));
mkdirSync(join(folder, "node_modules/@data-url/neighbour"), { recursive: true });
writeFileSync(join(folder, "node_modules/@data-url/neighbour/index.mjs"), `export const neighbour = "a package";`);
writeFileSync(join(folder, "node_modules/@data-url/neighbour/package.json"), `{ "name": "@data-url/neighbour", "exports": "./index.mjs" }`);
writeFileSync(join(folder, "prog.cjs"), `console.log("prog", globalThis.loaded)`);
writeFileSync(join(folder, "prog.ts"), `console.log("prog", globalThis.loaded, import.meta.main)`);
symlinkSync(process.execPath, join(folder, "node"));

const base64 = (code: string) => `data:text/javascript;base64,${btoa(code)}`;

async function run(title: string, executable: string, args: readonly string[]) {
  const child = Bun.spawn([executable, ...args], {
    cwd: folder, env: { ...process.env, NO_COLOR: "1" }, stdin: "ignore", stdout: "pipe", stderr: "pipe",
  });
  const [said, errors, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
  // For code that doesn't parse, the line begins with the name of the error here.
  const error = errors.split("\n").filter(line => /^\w*error:/i.test(line)).map(line => line.replace(/^\w+/, "error"));
  console.log(`${title}:`, said.trim().split("\n").concat(error).join(" | "), code);
}

const bun = process.execPath;
const node = join(folder, "node");
const load = `import { neighbour } from "@data-url/neighbour"; import { sep } from "node:path"; globalThis.loaded = neighbour + sep;`;
const register = `data:text/javascript,import { register } from "node:module"; import { pathToFileURL } from "node:url"; register("ts-node/esm", pathToFileURL("./"));`;
const dotted = "data:text/javascript,console.log('from data')";

await run("bun", bun, ["--import", base64(load), "prog.ts"]);
await run("node", node, ["--import", base64(load), "prog.cjs"]);
await run("one argument", node, [`--import=${base64("globalThis.loaded = 1")}`, "prog.cjs"]);
await run("percent-encoded", node, ["--import", "data:text/javascript,globalThis%2Eloaded%20=%202", "prog.cjs"]);
await run("required", node, ["-r", base64("globalThis.loaded = require('path').sep"), "prog.cjs"]);
await run("preloaded code", bun, ["--preload", base64("globalThis.loaded = 3"), "-e", "console.log(loaded)"]);
// For Bun the text after the last dot is an extension that it doesn't know. The program runs, the address doesn't.
await run("with a dot", node, ["--import", dotted, "prog.cjs"]);
await run("with a dot, bun", bun, ["--import", dotted, "prog.ts"]);
await run("register", node, ["--import", register, "prog.ts"]);
await run("no comma", bun, ["--import", "data:text/javascript", "prog.ts"]);
await run("bad base64", bun, ["--import", "data:text/javascript;base64,@@", "prog.ts"]);
await run("syntax", bun, ["--import", "data:text/javascript,(((", "prog.ts"]);
await run("throws", bun, ["--import", "data:text/javascript,throw 1", "prog.ts"]);
rmSync(folder, { recursive: true });
