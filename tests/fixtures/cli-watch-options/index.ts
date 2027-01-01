// `--watch` is an option only where an option can be: not as the value of another one, nor after the program or `--`.
import { type Lab, runCases } from "./lab.ts";

const CLEAR = "\x1b[2J\x1b[3J\x1b[H";
const COLOURS = { FORCE_COLOR: "1", NO_COLOR: "" };
const TEST = `import { test } from "bun:test"; test("--watch --no-clear-screen", () => {}); test("other", () => {})`;
const SAYS = `console.log("says", process.argv.slice(2).join())`;

async function runsOnce(lab: Lab, args: readonly string[], text: string) {
  console.log(" ", args.join(" "));
  lab.start(args);
  await lab.hears(text);
  await lab.ends();
}

async function isWatched(lab: Lab, args: readonly string[], text: string) {
  console.log(" ", args.join(" "));
  lab.start(args);
  await lab.hears(text);
  await lab.stays();
  lab.signal("SIGKILL");
  await lab.ends();
}

await runCases({
  async "programs"(lab) {
    lab.put("a.ts", SAYS);
    await runsOnce(lab, ["--title", "--watch", "a.ts"], "says \n");
    await runsOnce(lab, ["run", "--title", "--watch", "a.ts"], "says \n");
    await runsOnce(lab, ["--watch-kill-signal", "--watch", "a.ts"], "says \n");
    await runsOnce(lab, ["a.ts", "--watch"], "says --watch\n");
    await runsOnce(lab, ["run", "a.ts", "--watch"], "says --watch\n");
    await runsOnce(lab, ["--", "a.ts", "--watch"], "says --watch\n");
    await isWatched(lab, ["--watch", "--", "a.ts"], "says \n");
    await isWatched(lab, ["--title", "name", "--watch", "a.ts"], "says \n");
  },
  async "code"(lab) {
    const code = `console.log("says", process.argv.slice(1).join())`;
    await runsOnce(lab, ["-e", code, "--title", "--watch"], "says \n");
    await runsOnce(lab, ["-e", code, "x", "--watch"], "says x,--watch\n");
    await runsOnce(lab, ["-e", code, "--", "--watch"], "says --watch\n");
    await isWatched(lab, ["-e", code, "--watch"], "says \n");
    await isWatched(lab, ["-e", code, "--watch", "x", "--y"], "says x,--y\n");
    await isWatched(lab, ["-e", code, "-bi", "--watch"], "says \n");
  },
  async "refused"(lab) {
    lab.put("a.ts", SAYS);
    lab.put("a.test.ts", TEST);
    for (const args of [["-e", "1", "-x"], ["-e", "1", "-bz"], ["-e", "1", "-t", "--watch"], ["-x", "a.ts"], ["run", "-v", "a.ts"], ["test", "-F", "a"], ["test", "-b"]]) {
      await runsOnce(lab, args, `error: Invalid Argument '-${args.find(arg => /^-[^-e]/.test(arg))!.at(-1)}'\n`);
    }
    await runsOnce(lab, ["-e", "1", "--title"], "error: The argument '--title' requires a value but none was supplied.\n");
    await runsOnce(lab, ["test", "--watch", "-t"], "error: The argument '-t' requires a value but none was supplied.\n");
    await runsOnce(lab, ["-e", "1", "-b=1"], "error: The argument '-b' does not take a value.\n");
  },
  async "--cwd"(lab) {
    const code = `console.log("in", process.cwd().split("/").at(-1), process.argv.slice(1).join())`;
    lab.put("s/a.ts", `import { basename } from "node:path"; console.log("in", basename(process.cwd()), process.execArgv.join())`);
    lab.put("s/a.test.ts", TEST);
    lab.put("s/package.json", `{ "scripts": { "go": "echo went" } }`);
    await runsOnce(lab, ["-e", code, "--cwd", "s", "q"], "in s q\n");
    await runsOnce(lab, ["--cwd", "s", "a.ts"], "in s --cwd,s\n");
    await runsOnce(lab, ["run", "--cwd=s", "a.ts"], "in s --cwd=s\n");
    await runsOnce(lab, ["--cwd", "nowhere", "--cwd", "./s", "a.ts"], "in s --cwd,nowhere,--cwd,./s\n");
    await runsOnce(lab, ["run", "--cwd", "s", "go"], "went\n");
    await runsOnce(lab, ["test", "--cwd", "s", "-t", "other"], "1 pass");
    await runsOnce(lab, ["-e", code, "--cwd", "nowhere"], `ENOENT: No such file or directory: Could not change directory to "nowhere" (chdir)\n`);
    await isWatched(lab, ["--watch", "--cwd", "s", "a.ts"], "in s --watch,--cwd,s\n");
  },
  async "an empty --cwd"(lab) {
    const code = `console.log("stays", process.cwd().includes("watch-run-", process.cwd().lastIndexOf("/")), process.execArgv.slice(-2).join("|"))`;
    lab.put("a.ts", code);
    lab.put("s/a.ts", `console.log("in s")`);
    await runsOnce(lab, ["--cwd=", "a.ts"], "stays true --cwd=\n");
    await runsOnce(lab, ["run", "--cwd", "", "a.ts"], "stays true --cwd|\n");
    await runsOnce(lab, ["--cwd=s", "--cwd=", "a.ts"], "stays true --cwd=s|--cwd=\n");
    await runsOnce(lab, ["-e", code, "--cwd", ""], "stays true --cwd|\n");
  },
  async "preloads"(lab) {
    lab.put("a.ts", `console.log("then", globalThis.loaded.join(), import.meta.main)`);
    lab.put("c.cjs", `(globalThis.loaded ??= []).push("c"); console.log("c", require.main === module)`);
    lab.put("m.ts", `await 0; (globalThis.loaded ??= []).push("m"); console.log("m", import.meta.main)`);
    lab.put("bad.ts", `throw new Error("bad preload")`);
    lab.put("a.test.ts", `import { test } from "bun:test"; test("loaded " + globalThis.loaded, () => {}); test("other", () => {})`);
    const code = `console.log("then", globalThis.loaded.join(), process.argv.slice(1).join())`;
    await runsOnce(lab, ["--import", "./m.ts", "-r", "./c.cjs", "a.ts"], "c false\nm false\nthen c,m true\n");
    await runsOnce(lab, ["run", "--preload=./m.ts", "-r./m.ts", "a.ts"], "m false\nthen m true\n");
    await runsOnce(lab, ["-e", code, "--preload", "./m.ts", "--require", "./c.cjs", "q"], "m false\nc false\nthen m,c q\n");
    await runsOnce(lab, ["-p", "loaded.length", "--preload", "./m.ts"], "m false\n1\n");
    await runsOnce(lab, ["test", "-r", "./m.ts", "-tloaded m", "a.test.ts"], "1 pass");
    await runsOnce(lab, ["-e", code, "--preload", "m.ts"], `error: preload not found "m.ts"\n`);
    await runsOnce(lab, ["test", "-r", "./none.ts"], `error: preload not found "./none.ts"\n`);
    await runsOnce(lab, ["--preload", "./none.ts", "none.ts"], `error: Module not found "none.ts"\n`);
    await runsOnce(lab, ["-r", "./bad.ts", "a.ts"], "error: bad preload\n");
  },
  async "a preload that changes"(lab) {
    lab.put("m.ts", `console.log("one")`);
    lab.start(["--watch", "-e", `console.log("then")`, "--preload", "./m.ts"]);
    await lab.hears("one\nthen\n");
    lab.put("m.ts", `throw new Error("two")`);
    await lab.hears("error: two\n");
    await lab.stays();
    lab.put("m.ts", `console.log("three")`);
    await lab.hears("three\nthen\n");
  },
  async "tests"(lab) {
    lab.put("a.test.ts", TEST);
    await runsOnce(lab, ["test", "-t", "--watch"], "1 pass");
    await runsOnce(lab, ["test", "--test-name-pattern", "--watch", "a.test.ts"], "1 pass");
    await runsOnce(lab, ["test", "--", "--watch"], "did not match any test files");
    await runsOnce(lab, ["test", "--", "a.test.ts", "--watch"], "2 pass");
    await runsOnce(lab, ["test", "-ut", "--watch"], "1 pass");
    await runsOnce(lab, ["test", "-t=other", "a.test.ts"], "1 pass");
    await isWatched(lab, ["test", "a.test.ts", "--watch"], "2 pass");
    await isWatched(lab, ["test", "-u", "--watch"], "2 pass");
    await isWatched(lab, ["test", "-iu", "--watch", "-t", "other"], "1 pass");
    await isWatched(lab, ["test", "--bail", "--watch"], "2 pass");
  },
  async "--no-clear-screen"(lab) {
    lab.put("a.ts", SAYS);
    lab.start(["--watch", "--title", "--no-clear-screen", "a.ts"], COLOURS);
    await lab.hears("says \n");
    lab.put("a.ts", `console.log("next")`);
    await lab.hears(CLEAR);
    await lab.hears("next\n");
    lab.signal("SIGKILL");
    await lab.ends();
    lab.put("a.test.ts", TEST);
    lab.start(["test", "--watch", "-t", "--no-clear-screen"], COLOURS);
    await lab.hears("1 pass");
    lab.put("a.test.ts", `console.log("next")`);
    await lab.hears(CLEAR);
    await lab.hears("next\n");
  },
  async "--watch-kill-signal"(lab) {
    const source = (round: string) => `process.on("SIGTERM", () => console.log("no")).on("SIGUSR2", () => console.log("yes")); console.log("${round}"); setInterval(() => {}, 1000)`;
    lab.put("a.ts", source("one"));
    lab.start(["--watch-kill-signal", "SIGTERM", "--watch", "--watch-kill-signal", "SIGUSR2", "--title", "--watch-kill-signal=nope", "a.ts"]);
    await lab.hears("one\n");
    lab.put("a.ts", source("two"));
    await lab.hears("yes\ntwo\n");
  },
});
