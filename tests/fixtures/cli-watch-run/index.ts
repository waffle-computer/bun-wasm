import { runCases } from "./lab.ts";

const STAYS = "; setInterval(() => {}, 1000)";

await runCases({
  async "a new program in the same process"(lab) {
    const source = (round: string) => `const { pid, argv, execArgv, env } = process; const before = globalThis.seen; globalThis.seen = true;
      console.log("${round}", argv.slice(2).join(), execArgv.join(), env.KEPT, before, pid === Number(await Bun.file("pid").text().catch(() => pid)));
      env.KEPT = "changed"; await Bun.write("pid", String(pid))${STAYS}`;
    lab.put("a.ts", source("one"));
    lab.start(["--watch", "a.ts", "x", "--y"], { KEPT: "kept" });
    await lab.hears("one x,--y --watch kept undefined true\n");
    lab.put("a.ts", source("two"));
    await lab.hears("two x,--y --watch kept undefined true\n");
  },
  async "a program that has ended"(lab) {
    lab.put("a.ts", `process.on("beforeExit", () => console.log("done")).on("exit", () => console.log("exit")); console.log("one")`);
    lab.start(["--watch", "run", "a.ts"]);
    await lab.hears("one\ndone\n");
    await lab.stays();
    lab.replace("a.ts", `console.log("two"); process.exit(3)`);
    await lab.hears("two\n");
    await lab.ends();
  },
  async "files of the program"(lab) {
    const files: Record<string, (round: number) => string> = {
      "lib/used.ts": round => `export default ${round}`,
      "plain.cjs": round => `module.exports = ${round}`,
      "data.json": round => `{ "at": ${round} }`,
      "text.txt": round => String(round),
      "needed.json": round => `{ "at": ${round} }`,
      "late.ts": round => `export default ${round}`,
    };
    for (const [file, source] of Object.entries(files)) lab.put(file, source(1));
    lab.put("node_modules/pack/index.js", `export default "pack 1"`);
    lab.put("read.txt", "");
    lab.put("unused.ts", "");
    lab.put("a.ts", `import used from "./lib/used"; import plain from "./plain.cjs"; import data from "./data.json"; import text from "./text.txt"; import pack from "pack";
      const { default: late } = await import("./late"); require("node:fs").readFileSync("read.txt");
      console.log(used, plain, data.at, text, require("./needed.json").at, late, pack)${STAYS}`);
    lab.start(["run", "--watch", "a.ts"]);
    await lab.hears("1 1 1 1 1 1 pack 1\n");
    for (const file of ["node_modules/pack/index.js", "unused.ts", "read.txt"]) lab.put(file, `export default "pack 2"`);
    await lab.stays("other files");
    const rounds = Object.keys(files).map(() => 1);
    for (const [index, file] of Object.keys(files).entries()) {
      rounds[index] = 2;
      lab.replace(file, files[file](2));
      await lab.hears(`${rounds.join(" ")} pack 2\n`);
    }
  },
  async "standard input goes on"(lab) {
    const source = (round: string) => `console.log("${round}"); process.stdin.on("data", line => console.log("${round}", String(line).trim()))`;
    lab.put("a.ts", source("one"));
    lab.start(["--watch", "a.ts"]);
    await lab.hears("one\n");
    lab.type("first\n");
    await lab.hears("one first\n");
    lab.put("a.ts", source("two"));
    await lab.hears("two\n");
    lab.type("second\n");
    await lab.hears("two second\n");
  },
  async "code of the command line"(lab) {
    lab.put("b.ts", `export default "one"`);
    lab.start(["--watch", "-e", "import b from './b'; console.log(b)"]);
    await lab.hears("one\n");
    lab.put("b.ts", `export default "two"`);
    await lab.hears("two\n");
  },
  async "a package script"(lab) {
    lab.put("package.json", `{ "scripts": { "dev": "${process.execPath} --watch a.ts", "once": "${process.execPath} a.ts" } }`);
    lab.put("a.ts", `console.log("one", process.execArgv.length)`);
    lab.start(["--watch", "run", "once"]);
    await lab.hears("one 0\n");
    await lab.ends();
    lab.start(["run", "dev"]);
    await lab.hears("one 1\n");
    lab.put("a.ts", `console.log("two")`);
    await lab.hears("two\n");
    await lab.stays();
    lab.signal("SIGINT");
    await lab.ends();
  },
});
