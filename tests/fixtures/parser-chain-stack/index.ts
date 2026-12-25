// A long chain of generated CommonJS exports must load or leave the parser usable.
const { spawnSync }: typeof import("node:child_process") = require("node:child_process");
const fs: typeof import("node:fs") = require("node:fs");
const path: typeof import("node:path") = require("node:path");

const targets = 100;
const deeper = 400;

function loadChain(name: string, length: number): void {
  const file = path.join(process.cwd(), `${name}.cjs`);
  let source = "";
  for (let index = 0; index < length; index++) source += `exports.a${index} = `;
  fs.writeFileSync(file, `${source}void 0;\n`);
  const loaded: Record<string, unknown> = require(file);
  if (Object.keys(loaded).length !== length) throw new Error(`${name} exported ${Object.keys(loaded).length} names`);
}

function loadChains(): void {
  loadChain("chain", targets);
  console.log(targets, "chained export targets loaded");

  try { loadChain("deeper", deeper); } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  console.log(deeper, "chained export targets survived");

  loadChain("again", targets);
  console.log("continued");
}

if (process.argv[2] === "load") {
  loadChains();
} else {
  const child = spawnSync(process.execPath, [__filename, "load"], { encoding: "utf8" });
  process.stdout.write(child.stdout);
  process.stderr.write(child.stderr);
  if (child.status !== 0) throw new Error(`chain child exited ${child.status}`);
}
