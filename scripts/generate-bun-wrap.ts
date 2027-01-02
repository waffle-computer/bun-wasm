import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const [source, destination] = process.argv.slice(2);
if (!source || !destination) throw new Error("Usage: node scripts/generate-bun-wrap.ts <runtime.bun.js> <output.js>");
/** All that `runtime.bun.js` takes from elsewhere. */
const BASE = 'export * from "./runtime";\n';
const own = readFileSync(source, "utf8");
if (!own.includes(BASE)) throw new Error("Bun's runtime no longer adds to runtime.js");
const runtime = readFileSync(join(dirname(source), "runtime.js"), "utf8") + own.replace(BASE, "");
const names = Array.from(runtime.matchAll(/^export var ([$\w]+)\s*=/gm), match => match[1]);
for (const helper of ["__decorateElement", "__using", "__callDispose"])
  if (!names.includes(helper)) throw new Error(`Bun's runtime has no ${helper}`);
writeFileSync(destination, `(function () {\n${runtime.replace(/^export var /gm, "var ")}\nreturn { ${names.join(", ")} };\n})\n`);
