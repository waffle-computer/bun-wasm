import { test } from "bun:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runBun, type Command } from "./command.ts";

function createMonorepo(directory: string): void {
  mkdirSync(join(directory, "packages/lib"), { recursive: true });
  mkdirSync(join(directory, "packages/app"), { recursive: true });
  mkdirSync(join(directory, "packages/tool"), { recursive: true });
  mkdirSync(join(directory, "packages/build"), { recursive: true });

  writeFileSync(join(directory, "package.json"), JSON.stringify({
    name: "mono-root",
    workspaces: ["packages/*"],
    scripts: {
      "build:a": "echo root-build-a",
      "build:b": "echo root-build-b",
      run: "echo root-run-script-should-not-execute",
      inner: "echo inner-rewritten",
      outer: "npm run inner",
      fail: "echo fail-marker && exit 7",
      after: "echo after-marker",
      slow: "bun -e 'await Bun.sleep(5000); console.log(\"slow-finished\")'",
    },
  }, null, 2));

  writeFileSync(join(directory, "packages/lib/package.json"), JSON.stringify({
    name: "@mono/lib",
    scripts: {
      prebuild: "echo lib-prebuild >> ../../order.log && echo lib-prebuild",
      build: "echo lib-build >> ../../order.log && echo lib-build",
      postbuild: "echo lib-postbuild >> ../../order.log && echo lib-postbuild",
      lint: "echo lib-lint-script",
      list: "echo lib-list-script",
      "fail-chain": "echo lib-fail-main",
      "prefail-chain": "echo lib-prefail && exit 5",
      "postfail-chain": "echo lib-postfail",
    },
  }, null, 2));

  writeFileSync(join(directory, "packages/app/package.json"), JSON.stringify({
    name: "@mono/app",
    dependencies: { "@mono/lib": "workspace:*" },
    scripts: {
      build: "echo app-build >> ../../order.log && echo app-build",
      lint: "echo app-lint-script",
      "echo-env": "echo CUSTOM=$CUSTOM_FLAG",
      "echo-args": "bun ../../args.ts",
    },
  }, null, 2));

  writeFileSync(join(directory, "packages/tool/package.json"), JSON.stringify({
    name: "tool-cli",
    scripts: {
      build: "echo tool-build",
    },
  }, null, 2));

  writeFileSync(join(directory, "packages/build/package.json"), JSON.stringify({
    name: "build",
    scripts: {
      build: "echo build-pkg-build",
      check: "echo build-pkg-check-script",
      fmt: "echo build-pkg-fmt-script",
      lint: "echo build-pkg-lint-script",
      run: "echo build-pkg-run-script",
      task: "echo build-pkg-task-script",
    },
  }, null, 2));

  writeFileSync(join(directory, ".env.custom"), "CUSTOM_FLAG=loaded-from-env-file\n");
  writeFileSync(join(directory, "args.ts"), 'console.log("ARGS=" + JSON.stringify(process.argv.slice(2)));\n');
  writeFileSync(join(directory, "a.ts"), 'console.log("file-a:", 2 + 3);\n');
  writeFileSync(join(directory, "-entry.ts"), 'console.log("dash-entry:", 3 + 4);\n');
  writeFileSync(join(directory, "b.ts"), 'console.log("file-b:", 4 + 5);\n');
  writeFileSync(join(directory, "sample.test.ts"), 'import { expect, test } from "bun:test";\ntest("ok", () => expect(1 + 1).toBe(2));\n');
}

async function filterTopologicalPrePostAndNegation(directory: string): Promise<void> {
  const out = await run(directory, ["--filter", "*", "build"]);
  assert.match(out, /tool-build/);
  assert.match(out, /lib-prebuild/);
  assert.match(out, /lib-build/);
  assert.match(out, /lib-postbuild/);
  assert.match(out, /app-build/);
  const order = readFileSync(join(directory, "order.log"), "utf8").trim().split("\n");
  assert.deepEqual(order, ["lib-prebuild", "lib-build", "lib-postbuild", "app-build"]);

  const negated = await run(directory, ["--filter", "@mono/*", "--filter", "!@mono/lib", "build"]);
  assert.match(negated, /app-build/);
  assert.doesNotMatch(negated, /lib-build/);
  assert.doesNotMatch(negated, /tool-build/);

  const byPath = await run(directory, ["-F", "./packages/tool", "build"]);
  assert.match(byPath, /tool-build/);
  assert.doesNotMatch(byPath, /app-build/);

  const failedChain = await run(directory, ["--filter", "@mono/lib", "fail-chain"], { expected: 5 });
  assert.match(failedChain, /lib-prefail/);
  assert.match(failedChain, /@mono\/lib fail-chain: Skipped/);
  assert.match(failedChain, /@mono\/lib postfail-chain: Skipped/);
  assert.doesNotMatch(failedChain, /lib-fail-main/);
}

async function workspacesIfPresentLintAndEnvPassthrough(directory: string): Promise<void> {
  const missingFail = await run(directory, ["--workspaces", "lint"], { expected: 1 });
  assert.match(missingFail, /Missing 'lint' script/);

  const lintOut = await run(directory, ["--workspaces", "--if-present", "lint"]);
  assert.match(lintOut, /lib-lint-script/);
  assert.match(lintOut, /app-lint-script/);

  const envOut = await run(directory, ["--env-file=.env.custom", "--filter", "@mono/app", "echo-env"]);
  assert.match(envOut, /CUSTOM=loaded-from-env-file/);

  const passthroughOut = await run(directory, ["--filter", "@mono/app", "echo-args", "--flag", "hello world"]);
  assert.match(passthroughOut, /ARGS=\["--flag","hello world"\]/);

  const bunOptionsOut = await run(directory, ["echo-args", "from-bun-options"], {
    env: { BUN_OPTIONS: '--filter "@mono/app"' },
  });
  assert.match(bunOptionsOut, /ARGS=\["from-bun-options"\]/);

  const cwdOut = await run(directory, ["--cwd", join(directory, "packages/app"), "--filter", "@mono/app", "build"]);
  assert.match(cwdOut, /app-build/);

  // Missing selector values must fail before invoking any runner (even when a "run" script exists).
  const missingLong = await run(directory, ["run", "--filter"], { expected: 1 });
  assert.match(missingLong, /requires a value/);
  assert.doesNotMatch(missingLong, /root-run-script-should-not-execute/);
  const missingShort = await run(directory, ["run", "-F"], { expected: 1 });
  assert.match(missingShort, /requires a value/);
  assert.doesNotMatch(missingShort, /root-run-script-should-not-execute/);

  // `--filter '*' list` runs the workspace `list` script instead of `bun pm ls`.
  const listScriptOut = await run(directory, ["--filter", "*", "list"]);
  assert.match(listScriptOut, /lib-list-script/);

  // `--filter build lint` and `--filter build -ptsconfig.json check` run the workspace scripts.
  const buildPkgLintOut = await run(directory, ["--filter", "build", "lint"]);
  assert.match(buildPkgLintOut, /build-pkg-lint-script/);
  assert.doesNotMatch(buildPkgLintOut, /lib-lint-script/);
  const buildPkgCheckOut = await run(directory, ["--filter", "build", "-ptsconfig.json", "check"]);
  assert.match(buildPkgCheckOut, /build-pkg-check-script/);

  // `--filter build* run task` runs the script named `run` with `task` as its argument (unlike `run --filter`).
  const filterRunScript = await run(directory, ["--filter", "build*", "run", "task"]);
  assert.match(filterRunScript, /build-pkg-run-script task/);
  assert.doesNotMatch(filterRunScript, /build-pkg-task-script/);
  const runFilterTask = await run(directory, ["run", "--filter", "build*", "task"]);
  assert.match(runFilterTask, /build-pkg-task-script/);
  assert.doesNotMatch(runFilterTask, /build-pkg-run-script/);

  // First `--` immediately after a script name is consumed as a separator; a second `--` passes through.
  const sepConsumed = await run(directory, ["--filter", "@mono/app", "echo-args", "--", "--flag"]);
  assert.match(sepConsumed, /ARGS=\["--flag"\]/);
  const secondSepKept = await run(directory, ["--filter", "@mono/app", "echo-args", "--", "--", "--flag"]);
  assert.match(secondSepKept, /ARGS=\["--","--flag"\]/);
  const afterDoubleDashSep = await run(directory, ["--filter", "@mono/app", "--", "echo-args", "--", "--flag"]);
  assert.match(afterDoubleDashSep, /ARGS=\["--flag"\]/);

  // Tool-specific overrides (`--help`, `--no-script`, `-l fmt --help`, `-v fmt --help`) route to `bun-tools.wasm`.
  const lintHelpOut = await run(directory, ["--filter", "*", "lint", "--help"]);
  assert.match(lintHelpOut, /Usage: bun lint/);
  assert.doesNotMatch(lintHelpOut, /lib-lint-script/);
  const fmtHelpOut = await run(directory, ["--filter", "*", "-l", "fmt", "--help"]);
  assert.match(fmtHelpOut, /Usage: bun fmt/);
  assert.doesNotMatch(fmtHelpOut, /build-pkg-fmt-script/);
  const fmtVersionHelpOut = await run(directory, ["--filter", "build*", "-v", "fmt", "--help"]);
  assert.match(fmtVersionHelpOut, /Usage: bun fmt/);
  assert.doesNotMatch(fmtVersionHelpOut, /build-pkg-fmt-script/);
  const fmtBvhHelpOut = await run(directory, ["-bvh", "fmt", "--help"]);
  assert.match(fmtBvhHelpOut, /Usage: bun fmt/);
  const unformattedPath = join(directory, "unformatted.ts");
  const unformattedSource = "const   x=1\n";
  writeFileSync(unformattedPath, unformattedSource);
  const fmtHelpAcrossCwd = await run(directory, ["-h", "--cwd", "/", "fmt", "unformatted.ts"]);
  assert.match(fmtHelpAcrossCwd, /Usage: bun fmt/);
  assert.equal(readFileSync(unformattedPath, "utf8"), unformattedSource);
  const fmtVhAcrossCwd = await run(directory, ["-vh", "--cwd", "/", "fmt", "unformatted.ts"]);
  assert.match(fmtVhAcrossCwd, /Usage: bun fmt/);
  assert.equal(readFileSync(unformattedPath, "utf8"), unformattedSource);
  const checkVersionHelpOut = await run(directory, ["--filter", "build*", "-v", "check", "--help"], { expected: 1 });
  assert.match(checkVersionHelpOut, /Invalid Argument '-v'/);
  const evalPrintOut = await run(directory, ["-bp1+1", "lint", "--help"]);
  assert.equal(evalPrintOut.trim(), "2");
  const barePrintOut = await run(directory, ["-p1+1", "lint", "--help"]);
  assert.equal(barePrintOut.trim(), "2");
  const versionChainOut = await run(directory, ["-bvp1+1", "lint", "--help"]);
  assert.match(versionChainOut.trim(), /^\d+\.\d+\.\d+$/);
  const versionWithIOut = await run(directory, ["-bvi", "a.ts"]);
  assert.match(versionWithIOut.trim(), /^\d+\.\d+\.\d+$/);
  assert.doesNotMatch(versionWithIOut, /file-a: 5/);
  const versionWithCOut = await run(directory, ["-bvc", "a.ts"]);
  assert.match(versionWithCOut.trim(), /^\d+\.\d+\.\d+$/);
  assert.doesNotMatch(versionWithCOut, /file-a: 5/);
  const helpOverVersionChainOut = await run(directory, ["-bvhp1+1", "lint", "--help"]);
  assert.match(helpOverVersionChainOut, /Usage: bun/);
  const runBeFileOut = await run(directory, ["run", "-be", 'console.log("eval-only")', "a.ts"]);
  assert.match(runBeFileOut, /file-a: 5/);
  assert.doesNotMatch(runBeFileOut, /eval-only/);
  const runBeDashEntryOut = await run(directory, ["run", "-be", 'console.log("eval-only")', "--", "-entry.ts"]);
  assert.match(runBeDashEntryOut, /dash-entry: 7/);
  assert.doesNotMatch(runBeDashEntryOut, /eval-only/);
  const runBeFlagValueOut = await run(directory, ["run", "-be", 'console.log("eval-only")', "--conditions", "custom"]);
  assert.match(runBeFlagValueOut, /eval-only/);
  const noScriptLintOut = await run(directory, ["--no-script", "--filter", "*", "lint"]);
  assert.doesNotMatch(noScriptLintOut, /lib-lint-script/);
  assert.doesNotMatch(noScriptLintOut, /app-lint-script/);
}

async function parallelSequentialAbortAndRawFiles(directory: string): Promise<void> {
  const globOut = await run(directory, ["run", "--parallel", "build:*"]);
  assert.match(globOut, /build:a \| root-build-a/);
  assert.match(globOut, /build:b \| root-build-b/);

  const seqContinue = await run(directory, ["run", "--sequential", "--no-exit-on-error", "fail", "after"],
    { expected: 7 },
  );
  assert.match(seqContinue, /fail\s+\| fail-marker/);
  assert.match(seqContinue, /after\s+\| after-marker/);

  const abortOut = await run(directory, ["run", "--parallel", "fail", "slow"], { expected: 7 });
  assert.match(abortOut, /fail \| fail-marker/);
  assert.doesNotMatch(abortOut, /slow-finished/);

  const wsParallel = await run(directory, ["run", "--workspaces", "--parallel", "build"]);
  assert.match(wsParallel, /@mono\/lib:build \| lib-prebuild/);
  assert.match(wsParallel, /@mono\/lib:build \| lib-build/);
  assert.match(wsParallel, /@mono\/app:build \| app-build/);
  assert.match(wsParallel, /tool-cli:build\s+\| tool-build/);

  const filesOut = await run(directory, ["run", "--parallel", "outer", "./a.ts", "./b.ts"]);
  assert.match(filesOut, /outer\s+\| inner-rewritten/);
  assert.match(filesOut, /\.\/a\.ts \| file-a: 5/);
  assert.match(filesOut, /\.\/b\.ts \| file-b: 9/);

  // `bun test` must stay routed to the test runner, never hijacked by multi_run.
  const testOut = await run(directory, ["test", "sample.test.ts"]);
  assert.match(testOut, /1 pass/);
}

/** What Bun printed, whichever way. */
const run = async (directory: string, args: readonly string[], command?: Command): Promise<string> => (await runBun(directory, args, command)).output;

const inMonorepo = (check: (directory: string) => Promise<void>) => async () => {
  const directory = mkdtempSync("/tmp/workspace-");
  try {
    createMonorepo(directory);
    await check(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

const LIMIT_MS = 120_000;
test("--filter runs workspaces after what they need, with the scripts before and after, and can leave one out", inMonorepo(filterTopologicalPrePostAndNegation), LIMIT_MS);
test("--workspaces, --if-present, --env-file, --cwd, and what goes on to a script", inMonorepo(workspacesIfPresentLintAndEnvPassthrough), LIMIT_MS);
test("--parallel and --sequential run several scripts and files, and stop when one fails", inMonorepo(parallelSequentialAbortAndRawFiles), LIMIT_MS);
