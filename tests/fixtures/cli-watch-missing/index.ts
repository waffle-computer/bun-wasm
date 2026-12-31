// `bun --watch` starts the program again when a module is there that was missing. Bun waits for a
// change of a file that it knows, so here `expected.txt` says what this runtime prints.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** Only the end of a hang. */
const LIMIT_MS = 20_000;
const folder = mkdtempSync(join(tmpdir(), "watch-missing-"));
const project = join(folder, "app");

function put(file: string, text: string) {
  const path = join(folder, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

put("app/package.json", "{}");
put("app/tsconfig.json", `{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }`);
const imports = ["./near", "./lib/deep/far", "../outside/file.ts", "@/alias", "pack", "@scope/pack/part"];
put("app/a.ts", `${imports.map(name => `import ${JSON.stringify(name)};`).join("\n")}\nrequire("./needed");\nconsole.log("whole");\nprocess.chdir("/");`);

const child = Bun.spawn([process.execPath, "--watch", "a.ts"], { cwd: project, env: { ...process.env, NO_COLOR: "1" }, stdout: "pipe", stderr: "pipe" });
let said = "";
async function hear(stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  for await (const bytes of stream) said += decoder.decode(bytes, { stream: true });
}
void hear(child.stdout);
void hear(child.stderr);

async function hears(text: string) {
  const end = Date.now() + LIMIT_MS;
  while (!said.includes(text)) {
    if (Date.now() > end) throw new Error(`never said ${JSON.stringify(text)}, but ${JSON.stringify(said)}`);
    await Bun.sleep(5);
  }
  said = "";
  console.log(text.trim());
}

try {
  const files = ["app/near.ts", "app/lib/deep/far.ts", "outside/file.ts", "app/src/alias.ts"];
  for (const [index, file] of files.entries()) {
    await hears(`Cannot find module '${imports[index]}'`);
    put(file, "export {}");
  }
  await hears("Cannot find package 'pack'");
  put("app/node_modules/pack/package.json", `{ "main": "main.js" }`);
  put("app/node_modules/pack/main.js", "export {}");
  await hears("Cannot find module '@scope/pack/part'");
  put("app/node_modules/@scope/pack/part.js", "export {}");
  await hears("Cannot find module './needed'");
  put("app/needed.ts", "export {}");
  await hears("whole\n");
  // The program has gone to another folder, and its entry is named from the first one.
  put("app/a.ts", `console.log("last")`);
  await hears("last\n");
} finally {
  child.kill("SIGKILL");
  await child.exited;
  rmSync(folder, { recursive: true, force: true });
}
