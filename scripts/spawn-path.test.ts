import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { load, service } from "./spawn-runtime-proc-fixture";

// Tests here start real processes or browsers. The limit only catches a hang.
setDefaultTimeout(120_000);

/** `programs` are the files that may be run. */
function fixture(programs: readonly string[]) {
  const fake = service();
  const asked: string[] = [];
  fake.native.procCanRun = (path: string) => { asked.push(path); return programs.includes(path); };
  return { which: load(fake).module.which, asked };
}

test("Bun.which takes the first match in PATH that may be run", () => {
  const { which, asked } = fixture(["/opt/bun/bin/bun", "/bin/bun"]);
  expect(which("bun", { PATH: "/blocked:/opt/bun/bin:/bin" })).toBe("/opt/bun/bin/bun");
  expect(asked).toEqual(["/blocked/bun", "/opt/bun/bin/bun"]);
  expect(which("bun", { PATH: "/blocked" })).toBeNull();
  expect(which("")).toBeNull();
});

for (const directory of ["/missing/../bin", "/bin/bun/..", "missing/../bin"]) test(`Bun.which leaves the components of ${directory} to the kernel`, () => {
  const { which, asked } = fixture(["/bin/bun"]);
  expect(which("bun", { PATH: directory })).toBeNull();
  expect(asked).toEqual([`${directory.startsWith("/") ? "" : "/work/"}${directory}/bun`]);
});

test("an empty PATH entry means the working directory, and a name with a slash is not looked for in PATH", () => {
  const { which } = fixture(["/work/bun", "/bin/bun", "/work/./bun"]);
  expect(which("bun", { PATH: ":/bin" })).toBe("/work/bun");
  expect(which("./bun", { PATH: "/missing" })).toBe("/work/bun");
  expect(which("/bin/bun", { PATH: "/missing" })).toBe("/bin/bun");
});

test("a package command is normalized before the start", () => {
  const fake = service();
  const seen: unknown[] = [];
  const f = load(fake, { spawnArguments(argv, cwd) { seen.push([argv, cwd]); return ["bun", "x"].concat(argv.slice(1)); } });
  f.module.spawn(["bunx", "package-name"], { cwd: "/tmp" });
  const child = Array.from(fake.children.values())[0]!;
  expect(seen).toEqual([[["bunx", "package-name"], "/tmp"]]);
  expect(child.request.argv).toEqual(["bun", "x", "package-name"]);
  expect(child.request.file).toBe("bun");
  fake.exit(child, 0);
});

for (const executable of ["bunx", "/bunx"]) test(`the package commands expand ${executable} before the start`, () => {
  const source = readFileSync(new URL("../crates/bunwasm-runtime/src/js/package_scripts.ts", import.meta.url), "utf8");
  const factory = runInNewContext(new Bun.Transpiler({ loader: "ts" }).transformSync(`globalThis.packageFactory = ${source}`));
  const packages = factory({ primordials: { Boolean }, native: {}, require() { return {}; } });
  const fake = service();
  const { module: api } = load(fake, { spawnArguments: packages.spawnArguments });
  api.spawn([executable, "package-name", "argument"]);
  const child = Array.from(fake.children.values())[0]!;
  expect(child.request.argv).toEqual(["bun", "x", "package-name", "argument"]);
  expect(child.request.file).toBe("bun");
  fake.exit(child, 0);
});

for (const PATH of [undefined, "", "/restricted", "/custom:/bin"]) test(`package scripts preserve PATH intent for ${String(PATH)}`, () => {
  const source = readFileSync(new URL("../crates/bunwasm-runtime/src/js/package_scripts.ts", import.meta.url), "utf8");
  const factory = runInNewContext(new Bun.Transpiler({ loader: "ts" }).transformSync(`globalThis.packageFactory = ${source}`));
  const process = { env: PATH === undefined ? {} : { PATH }, cwd: () => "/work/project", argv: ["bun", "app.ts"] };
  const path = require("node:path").posix;
  const packages = factory({
    primordials: { Boolean },
    native: { mainArg: () => "app.ts", exists: () => false, resolve: (file: string) => file, setMainPath() {} },
    require: (name: string) => name === "process" ? process : path,
  });
  packages.resolve("app.ts");
  expect(process.env).toMatchObject({ PATH: `/work/project/node_modules/.bin:/work/node_modules/.bin:/node_modules/.bin:${PATH ?? "/bin:/usr/bin"}` });
});
