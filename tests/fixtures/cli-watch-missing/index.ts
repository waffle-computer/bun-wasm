// A missing module that appears doesn't start the program again. A change of a file that it has loaded does.
import { type Lab, runCases } from "./lab.ts";

/** `module` is missing until `files` are there. */
async function appears(lab: Lab, module: string, files: Readonly<Record<string, string>>) {
  const source = (round: string) => `console.log("${round}"); const { at } = await import(${JSON.stringify(module)}); console.log("found", at)`;
  lab.put("a.ts", source("one"));
  lab.start(["--watch", "a.ts"]);
  await lab.hears("one\n");
  await lab.hears("Cannot find ");
  for (const [file, text] of Object.entries(files)) lab.put(file, text);
  await lab.stays("it appears");
  lab.put("a.ts", source("two"));
  await lab.hears("two\nfound 1\n");
}

await runCases({
  async "a file"(lab) {
    await appears(lab, "./lib/late", { "lib/late.ts": "export const at = 1" });
  },
  async "a package"(lab) {
    // With this folder there Bun installs nothing by itself.
    lab.put("node_modules/other/index.js", "");
    await appears(lab, "pack", { "node_modules/pack/index.js": "export const at = 1" });
  },
  async "a package with a file for import only"(lab) {
    const source = (round: string) => `console.log("${round}"); console.log(require("dual"))`;
    lab.put("node_modules/dual/package.json", `{ "exports": { "import": "./module.js", "require": "./needed.cjs" } }`);
    lab.put("node_modules/dual/module.js", "export default 1");
    lab.put("a.cjs", source("one"));
    lab.start(["--watch", "a.cjs"]);
    await lab.hears("one\n");
    await lab.hears("Cannot find ");
    await lab.stays();
    lab.put("node_modules/dual/needed.cjs", `module.exports = "needed"`);
    await lab.stays("it appears");
    lab.put("a.cjs", source("two"));
    await lab.hears("two\nneeded\n");
  },
});
