import { expect, test } from "bun:test";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";
import { browserBuildConfig, buildBrowserEntries, resolveRuntimePackage } from "./browser-build";

test("browser build uses consumer exports through a dotted Git cache, not sibling source", async () => {
  const scratch = await mkdtemp(join(process.env.TMPDIR ?? (existsSync("/work/tmp") ? "/work/tmp" : tmpdir()), "bun-wasm-package-resolver-"));
  try {
    const consumer = join(scratch, "consumer");
    const cached = join(scratch, "cache", "@bun-wasm.runtime.git.dead..beef");
    await mkdir(cached, { recursive: true });
    await mkdir(join(consumer, "node_modules/@bun-wasm"), { recursive: true });
    await writeFile(join(cached, "package.json"), JSON.stringify({ name: "waffle", type: "module", exports: { "./core": { types: "./wrong.d.ts", browser: "./browser.ts", node: "./wrong.js" }, "./errors": "./errors.ts", "./blocked": { browser: null, default: "./browser.ts" } } }));
    await writeFile(join(cached, "errors.ts"), 'export class RuntimeError extends Error {}');
    await writeFile(join(cached, "browser.ts"), 'import { RuntimeError } from "./errors.js"; export const provenance = "consumer-installed-git"; export const makeError = () => new RuntimeError();');
    await symlink(cached, join(consumer, "node_modules/waffle"));
    const entry = join(consumer, "main.ts");
    await writeFile(entry, 'export { provenance } from "waffle/core";');
    const installed = resolveRuntimePackage(entry);
    expect(installed.physical).toBe(cached);
    expect(installed.source("waffle/core")).toBe(join(consumer, "node_modules/waffle/browser.ts"));
    expect(() => installed.source("waffle/internal/private")).toThrow("not exported");
    expect(() => installed.source("waffle/blocked")).toThrow("not exported");
    const errors = join(consumer, "node_modules/waffle/errors.ts");
    expect(installed.relativeSource("./errors.js", installed.source("waffle/core"))).toBe(errors);
    expect(installed.relativeSource("./errors.js", join(cached, "browser.ts"))).toBe(errors);
    expect(installed.relativeSource("./errors.js", entry)).toBeUndefined();
    await writeFile(join(scratch, "cache/escape.ts"), "export {};");
    expect(() => installed.relativeSource("../escape.ts", join(cached, "browser.ts"))).toThrow("escapes installed package");
    const { outdir: _outdir, ...config } = browserBuildConfig([entry], join(scratch, "output"));
    const result = await Bun.build(config);
    expect(result.success).toBe(true);
    expect(await result.outputs[0]!.text()).toContain("consumer-installed-git");
    await writeFile(entry, 'import { makeError } from "waffle/core"; import { RuntimeError } from "@waffle-os/runtime/errors"; globalThis.sameErrorClass = makeError() instanceof RuntimeError;');
    const identityBuild = await Bun.build({ ...config, format: "iife", splitting: false });
    expect(identityBuild.success).toBe(true);
    const context = { sameErrorClass: false };
    runInNewContext(await identityBuild.outputs[0]!.text(), context);
    expect(context.sameErrorClass).toBe(true);
    expect(installed.relativeInput(join(cached, "proc/supervisor.ts"))).toBe("proc/supervisor.ts");
    expect(installed.relativeInput(join(dirname(cached), "unrelated/proc/supervisor.ts"))).toBeUndefined();
  } finally { await rm(scratch, { recursive: true, force: true }); }
});

test("Waffle imports from shared sources outside the app resolve to the app's runtime copy", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "bun-wasm-runtime-owner-"));
  try {
    // The repository root and the web app each install their own copy of the release, as CI does.
    for (const owner of ["root", "app"]) {
      const runtime = join(scratch, owner === "root" ? "node_modules/waffle" : "web/node_modules/waffle");
      await mkdir(runtime, { recursive: true });
      await writeFile(join(runtime, "package.json"), JSON.stringify({ name: "waffle", type: "module", exports: { "./core": "./core.ts" } }));
      await writeFile(join(runtime, "core.ts"), `export const token = Symbol("${owner}-runtime");`);
    }
    await mkdir(join(scratch, "src"));
    await writeFile(join(scratch, "src/shared.ts"), 'export { token as shared } from "waffle/core";');
    const entry = join(scratch, "web/main.ts");
    await writeFile(entry, 'import { token } from "waffle/core"; import { shared } from "../src/shared.ts"; globalThis.owner = token.description; globalThis.sameToken = token === shared;');
    const config = browserBuildConfig([entry], join(scratch, "output"), { splitting: false });
    const result = await Bun.build({ ...config, format: "iife" });
    expect(result.success).toBe(true);
    const context = { owner: "", sameToken: false };
    runInNewContext(await result.outputs[0]!.text(), context);
    const copies = Object.keys(result.metafile!.inputs).filter(path => path.endsWith("/core.ts")).length;
    expect({ owner: context.owner, sameToken: context.sameToken, copies }).toEqual({ owner: "app-runtime", sameToken: true, copies: 1 });
  } finally { await rm(scratch, { recursive: true, force: true }); }
});

for (const directFirst of [false, true]) test(`consumer runtime keeps file and package imports in one module identity, direct first: ${directFirst}`, async () => {
  const scratch = await mkdtemp(join(tmpdir(), "bun-wasm-runtime-identity-"));
  try {
    const consumer = join(scratch, "consumer");
    const cached = join(scratch, "cache.runtime..git");
    await mkdir(cached, { recursive: true });
    await mkdir(join(consumer, "node_modules"), { recursive: true });
    await writeFile(join(cached, "package.json"), JSON.stringify({ name: "waffle", type: "module", exports: { "./core": "./core.ts" } }));
    await writeFile(join(cached, "token.ts"), 'export const token = Symbol("runtime-owned-token");');
    await writeFile(join(cached, "core.ts"), 'export { token } from "./token.js";');
    await symlink(cached, join(consumer, "node_modules/waffle"));
    const entry = join(consumer, "main.ts");
    const direct = 'import { token as direct } from "./node_modules/waffle/token.ts";';
    const exported = 'import { token as exported } from "waffle/core";';
    const imports = directFirst ? [direct, exported] : [exported, direct];
    await writeFile(entry, imports.concat(["globalThis.sameToken = direct === exported;"]).join("\n"));
    const config = browserBuildConfig([entry], join(scratch, "output"), { splitting: false });
    const result = await Bun.build({ ...config, format: "iife" });
    expect(result.success).toBe(true);
    const context = { sameToken: false };
    runInNewContext(await result.outputs[0]!.text(), context);
    const identities = Object.keys(result.metafile!.inputs).filter(path => path.endsWith("/token.ts")).length;
    expect({ sameToken: context.sameToken, identities }).toEqual({ sameToken: true, identities: 1 });
  } finally { await rm(scratch, { recursive: true, force: true }); }
});

test("browser realms tree-shake shared modules independently", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "bun-wasm-realm-build-"));
  try {
    await writeFile(join(scratch, "shared.ts"), 'export const common = () => "common-marker"; export const page = () => "page-only-marker"; export const worker = () => "worker-only-marker";');
    await writeFile(join(scratch, "main.ts"), 'import { common, page } from "./shared"; console.log(common(), page());');
    await writeFile(join(scratch, "worker.ts"), 'import { common, worker } from "./shared"; console.log(common(), worker());');
    const build = await buildBrowserEntries([join(scratch, "main.ts"), join(scratch, "worker.ts")], join(scratch, "dist"));
    const code = await Bun.file(join(scratch, "dist/worker.js")).text();
    expect(code).toContain("worker-only-marker");
    expect(code).toContain("common-marker");
    expect(code).not.toContain("page-only-marker");
    const output = Object.entries(build.metafile!.outputs).find(([path]) => path.endsWith("/worker.js"))?.[1];
    expect(output).toBeDefined();
    expect(output!.imports).toEqual([]);
  } finally { await rm(scratch, { recursive: true, force: true }); }
});
