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
  },
  async "tests"(lab) {
    lab.put("a.test.ts", TEST);
    await runsOnce(lab, ["test", "-t", "--watch"], "1 pass");
    await runsOnce(lab, ["test", "--test-name-pattern", "--watch", "a.test.ts"], "1 pass");
    await runsOnce(lab, ["test", "--", "--watch"], "did not match any test files");
    await runsOnce(lab, ["test", "--", "a.test.ts", "--watch"], "2 pass");
    await isWatched(lab, ["test", "a.test.ts", "--watch"], "2 pass");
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
