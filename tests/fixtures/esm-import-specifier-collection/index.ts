// Resolve a large static import graph while retaining unrelated strings in the Worker.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const edges = 20000;
const retained = 400000;
const wide = "./wide/wide.mjs";

function generate(): void {
  mkdirSync("wide", { recursive: true });
  writeFileSync("wide/leaf.mjs", "export const value = 1;\n");
  const imports = Array.from({ length: edges }, (_, edge) => `import "./e${edge}/../leaf.mjs";`);
  writeFileSync("wide/wide.mjs", imports.concat(`export const edges = ${edges};`, "").join("\n"));
}

function fillStringBlocks(): (string | undefined)[] {
  const strings: (string | undefined)[] = new Array(retained);
  for (let index = 0; index < retained; index++) strings[index] = (index + 1e7).toString(36);
  for (let index = 0; index < retained; index += 8) strings[index] = undefined;
  return strings;
}

function loadGraph(): string {
  const child = spawnSync(process.execPath, [import.meta.path, "load"], {
    encoding: "utf8",
  });
  if (child.status === 0) return child.stdout.trim();
  return `exit ${child.status}: ${child.stderr.trim().split("\n")[0]}`;
}

if (process.argv[2] === "load") {
  const strings = fillStringBlocks();
  console.log("loaded", (await import(wide)).edges, "imports with", strings.length, "strings");
} else {
  generate();
  console.log(loadGraph());
}
