import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installFixture, installFixtureTargets } from "./install-fixture-command";

test("runtime tarball checks select each existing engine artifact once", () => {
  expect(installFixtureTargets({ BUN_WASM: "/wrong-single-core.wasm" }, "/fixture")).toEqual([
    { engine: "quickjs", wasm: "/fixture/dist/bun.wasm" },
    { engine: "jsc", wasm: "/fixture/dist/bun-jsc.wasm" },
    { engine: "browser", wasm: "/fixture/dist/bun-browser.wasm" },
  ]);
});

test("explicit source controls select one engine and its program without changing the matrix default", () => {
  expect(installFixtureTargets({ INSTALL_ENGINE: "quickjs", BUN_WASM: "/source-control.wasm" }, "/fixture")).toEqual([
    { engine: "quickjs", wasm: "/source-control.wasm" },
  ]);
  expect(installFixtureTargets({ INSTALL_ENGINE: "jsc" }, "/fixture")).toEqual([
    { engine: "jsc", wasm: "/fixture/dist/bun-jsc.wasm" },
  ]);
  expect(() => installFixtureTargets({ INSTALL_ENGINE: "invalid" }, "/fixture")).toThrow("Unknown install engine");
});

test("explicit CI subsets select only their producers", () => {
  expect(installFixtureTargets({ INSTALL_ENGINES: "quickjs,browser" }, "/fixture")).toEqual([
    { engine: "quickjs", wasm: "/fixture/dist/bun.wasm" },
    { engine: "browser", wasm: "/fixture/dist/bun-browser.wasm" },
  ]);
  expect(installFixtureTargets({ INSTALL_ENGINES: "quickjs,jsc,browser" }, "/fixture"))
    .toEqual(installFixtureTargets({}, "/fixture"));
  expect(installFixtureTargets({ INSTALL_ENGINES: "jsc" }, "/fixture")).toEqual([
    { engine: "jsc", wasm: "/fixture/dist/bun-jsc.wasm" },
  ]);
});

test.each(["", " ", "quickjs,", ",jsc", "quickjs,,browser", "quickjs,jsc,quickjs", "QuickJS", "quickjs, browser", "hermes", "quickjs browser"])("invalid CI subset %j fails instead of dropping checks", subset => {
  expect(() => installFixtureTargets({ INSTALL_ENGINES: subset }, "/fixture")).toThrow("INSTALL_ENGINES");
});

test.each([
  { INSTALL_ENGINE: "jsc" }, { INSTALL_ENGINE: "quickjs" }, { INSTALL_ENGINE: "" },
  { BUN_WASM: "/override.wasm" }, { BUN_WASM: "" },
])("CI subsets reject singular controls: %j", controls => {
  expect(() => installFixtureTargets({ ...controls, INSTALL_ENGINES: "quickjs,browser" }, "/fixture")).toThrow("INSTALL_ENGINES");
});

test.each(["quickjs", "jsc", "browser"])("singular %s retains its BUN_WASM override", engine => {
  expect(installFixtureTargets({ INSTALL_ENGINE: engine, BUN_WASM: "/custom.wasm" }, "/fixture"))
    .toEqual([{ engine, wasm: "/custom.wasm" }]);
});

let scratch: string | undefined;
afterAll(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }); });

test("an explicitly selected missing JSC artifact fails the real fixture child boundary", async () => {
  scratch = mkdtempSync(join(tmpdir(), "bun-wasm-installer-selection-"));
  const launcher = join(scratch, "launcher.ts");
  // Source-only launcher: exercise argv, file loading and failure propagation without a guest build.
  writeFileSync(launcher, `#!${process.execPath}
import { readFileSync } from "node:fs";
const index = process.argv.indexOf("--wasm");
readFileSync(process.argv[index + 1]);
`, { mode: 0o700 });
  const previous = process.env.BUN_WASM_LAUNCHER;
  process.env.BUN_WASM_LAUNCHER = launcher;
  try {
    const [target] = installFixtureTargets({ INSTALL_ENGINES: "jsc" }, scratch);
    if (!target) throw new Error("Missing selected JSC target");
    expect(existsSync(target.wasm)).toBe(false);
    await expect(installFixture(scratch, "http://127.0.0.1:1", [], 0, true, [], target)).rejects.toThrow(/ENOENT.*bun-jsc\.wasm/);
  } finally {
    if (previous === undefined) delete process.env.BUN_WASM_LAUNCHER;
    else process.env.BUN_WASM_LAUNCHER = previous;
  }
});

test.each([0, 1, "SIGKILL"] as const)("fixture child diagnostics preserve actual termination %j", async outcome => {
  const directory = mkdtempSync(join(tmpdir(), "bun-wasm-installer-exit-"));
  const launcher = join(directory, "launcher.ts");
  const body = outcome === "SIGKILL" ? 'process.kill(process.pid, "SIGKILL");' : `console.log("entered"); process.exit(${outcome});`;
  writeFileSync(launcher, `#!${process.execPath}\n${body}\n`, { mode: 0o700 });
  const previous = process.env.BUN_WASM_LAUNCHER;
  process.env.BUN_WASM_LAUNCHER = launcher;
  try {
    const run = installFixture(directory, "http://127.0.0.1:1", [], outcome === "SIGKILL" ? 0 : outcome, true, [], { engine: "jsc", wasm: "/unused.wasm" });
    if (outcome === "SIGKILL") await expect(run).rejects.toThrow(/engine=jsc code=null expected=0 signal=SIGKILL timerFired=false/);
    else expect(await run).toBe("entered\n");
  } finally {
    if (previous === undefined) delete process.env.BUN_WASM_LAUNCHER;
    else process.env.BUN_WASM_LAUNCHER = previous;
    rmSync(directory, { recursive: true, force: true });
  }
});
