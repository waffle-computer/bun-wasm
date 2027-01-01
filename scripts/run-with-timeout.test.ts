import { test, expect, setDefaultTimeout } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { onceStarted, ownedScenario, upInTime } from "./fixtures/deadline-scenario";
import { tmpdir } from "node:os";

// Tests here start real processes or browsers. The limit only catches a hang.
setDefaultTimeout(120_000);

const wrapper = join(import.meta.dir, "run-with-timeout.mts");
async function run(seconds: string, args: string[]) {
  const child = Bun.spawn(["node", wrapper, seconds, "node"].concat(args), { stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code, stdout, stderr };
}

test("command deadline preserves ordinary command exit and output", async () => {
  expect(await run("5", ["-e", 'console.log("ordinary-exit"); process.exit(7)'])).toEqual({ code: 7, stdout: "ordinary-exit\n", stderr: "" });
});

test("until-exit supervision retains command status without replacing file-owned hang caps", async () => {
  expect(await run("--until-exit", ["-e", 'console.log("file-owned-caps"); process.exit(11)'])).toEqual({ code: 11, stdout: "file-owned-caps\n", stderr: "" });
  const invalid = await run("0", ["-e", 'console.log("must not start")']);
  expect(invalid.code).not.toBe(0);
  expect(invalid.stdout).toBe("");
  expect(invalid.stderr).toContain("Usage:");
});

test.skipIf(process.platform !== "linux")("Node-entered numeric supervision reaps orphans while its command is still running", async () => {
  const result = await run("30", ["-e", `
const { spawn } = require("node:child_process");
const { existsSync, readFileSync } = require("node:fs");
const owned = [];
const launcher = spawn(process.execPath, ["-e", 'const {spawn}=require("node:child_process"); const child=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"}); child.unref(); console.log(child.pid);'], {stdio:["ignore","pipe","inherit"]});
launcher.stdout.on("data", bytes => owned.push(Number(String(bytes).trim())));
launcher.once("close", async () => {
  try {
    const pid = owned[0];
    if (!pid) throw new Error("missing orphan PID");
    process.kill(pid, "SIGKILL");
    const deadline = Date.now() + 10000;
    while (existsSync("/proc/" + pid)) {
      if (Date.now() >= deadline) throw new Error("owned orphan remains " + readFileSync("/proc/" + pid + "/stat", "utf8"));
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    console.log("orphan fully reaped before command exit");
    process.exitCode = 7;
  } catch (error) { console.error(error); process.exitCode = 1; }
});
`]);
  expect(result.code, result.stderr).toBe(7);
  expect(result.stdout).toBe("orphan fully reaped before command exit\n");
}, 40000);

test("command deadline diagnoses and removes its descendant process group", async () => {
  const scratch = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "bun-wasm-deadline-"));
  try {
    const fixture = join(scratch, "deadline-fixture.ts"), pidPath = join(scratch, "pid");
    await writeFile(fixture, `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
if (process.argv[2] !== "descendant") {
  writeFileSync(process.argv[2], String(process.pid));
  spawn(process.execPath, [import.meta.filename, "descendant"], { stdio: "inherit" });
} else console.log("descendant up " + Date.now());
setInterval(() => {}, 1000);
`);
    const result = await onceStarted(1, async (seconds) => {
      const spawned = Date.now();
      const value = await run(String(seconds), [fixture, pidPath]);
      expect(value.code, value.stderr).toBe(124);
      const started = /^descendant up (\d+)$/m.exec(value.stdout)?.[1];
      if (!upInTime(started === undefined ? undefined : Number(started), spawned, seconds)) return { up: false, stderr: value.stderr };
      return { up: true, value };
    });
    expect(result.stderr).toContain("command deadline exceeded after ");
    expect(result.stderr).toContain("owned process group");
    expect(result.stderr).toContain("deadline-fixture.ts descendant");
    const pid = Number(await readFile(pidPath, "utf8"));
    const ps = Bun.spawn(["ps", "-eo", "pgid=,stat="], { stdout: "pipe" });
    const listing = await new Response(ps.stdout).text();
    expect(await ps.exited).toBe(0);
    const live = listing.trim().split("\n").filter(line => {
      const [group, state] = line.trim().split(/\s+/);
      return Number(group) === pid && !state?.startsWith("Z");
    });
    expect(live).toEqual([]);
  } finally { await rm(scratch, { recursive: true, force: true }); }
});

test("command deadline lets teardown finish before forced termination", async () => {
  const result = await onceStarted(0.2, async (seconds) => {
    const value = await run(String(seconds), ["-e", `process.on("SIGTERM", () => { console.log("teardown complete"); process.exit(0); }); setInterval(() => {}, 1000); console.log("up");`]);
    expect(value.code, value.stderr).toBe(124);
    // The command itself is known before it runs, so it gets SIGTERM however late it comes up.
    if (!value.stdout.startsWith("up\n")) return { up: false, stderr: value.stderr };
    return { up: true, value };
  });
  expect(result.stdout).toBe("up\nteardown complete\n");
});

test("command deadline honors descendant grace after its launcher exits and preserves unrelated processes", () => ownedScenario("launcher"));

test("ordinary launcher exit removes reparented detached descendants", () => ownedScenario("quick-launcher"));

test("Bun command deadline preserves descendant grace after launcher exit", () => ownedScenario("launcher", "bun"));

test("Bun ordinary launcher exit removes reparented detached descendants", () => ownedScenario("quick-launcher", "bun"));

for (const runtime of ["node", "bun"] as const) {
  test(`${runtime} deadline grace does not depend on worker browser import startup`, () => ownedScenario("launcher", runtime, undefined, {
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${new URL("./fixtures/deadline-worker-import-control.ts", import.meta.url).href}`].filter(Boolean).join(" "),
  }));
}

// What a busy machine does to the scenarios above. A slow worker is still loading when the deadline passes.
// A slow launcher starts its worker after the tool has sent SIGTERM.
for (const slow of ["worker", "launcher"]) {
  test(`deadline grace is not judged when the ${slow} starts too slowly`, () => ownedScenario("launcher", "node", undefined, {
    DEADLINE_SLOW: slow,
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${new URL("./fixtures/deadline-slow-start.ts", import.meta.url).href}`].filter(Boolean).join(" "),
  }));
}
