import assert from "node:assert/strict";
import { cases } from "./graphs";

for (const { file, graph, valid } of cases(process.cwd())) {
  if (valid) await import(file);
  else await assert.rejects(import(file), graph === "tdz" ? /ReferenceError/ : /Fragment|circular/i);
}
console.log("live bindings, aliases, unresolved cycles and temporal dead zones");
