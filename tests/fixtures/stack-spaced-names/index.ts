// A path or script name with spaces or a quote in it is whole in a stack trace.
import { createRequire } from "node:module";
import { Script } from "node:vm";
import { failed } from "./two words/module.ts";

const { fail } = createRequire(import.meta.url)("./two words/a file.cjs") as { fail(): Error };
const script = new Script("(function inScript() { const error = new Error('it'); return error; })", { filename: "it's three words.js" });
const folder = import.meta.dir.replace(/\/?$/, "/");

/** The first frame, without the column, which is in the engine's own terms for a script without a file. */
function firstFrame({ stack }: Error): string | undefined {
  return stack?.split("\n")[1]?.trim().replace(folder, "./").replace(/:\d+(\)?)$/, "$1");
}
console.log(firstFrame(fail()));
console.log(firstFrame(failed));
console.log(firstFrame(script.runInThisContext()()));
