import { expect, setDefaultTimeout, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { build } from "vite";

const execute = promisify(execFile);
const ROOT = resolve(import.meta.dir, "../..");
// It packs, type-checks and bundles. The limits only catch a command that hangs.
const HANG_MS = 60_000;
setDefaultTimeout(4 * HANG_MS);

const CONSUMER = `
  import { installBun, BunNameTakenError, PUBLISHED_PROGRAMS, type BunRuntime } from "bun-wasm";
  import type { Runtime } from "waffle";
  import { RootPreviews, handlePreviewOriginRequest, showPreviewFrame, type PreviewOriginConfig } from "bun-wasm/preview-origins";
  const previewConfig: PreviewOriginConfig = { domain: "example.dev" };
  export const previews = () => new RootPreviews({ config: previewConfig, identity: "workspace" });
  export const previewHost = (request: Request) => handlePreviewOriginRequest(request, { domain: previewConfig.domain, ideOrigins: ["https://ide.example.dev"], asset: name => name });
  export const previewFrame = () => showPreviewFrame(previewConfig);
  const none = { source: async () => new Uint8Array() };
  export const own = (runtime: BunRuntime) => installBun(runtime, { adapter: "/bun-adapter.js", programs: { bun: none, packageManager: none } });
  export const published = (runtime: Runtime) => installBun(runtime, { adapter: new URL("https://example.test/bun-adapter.js") });
  export { BunNameTakenError, PUBLISHED_PROGRAMS };
`;

async function pack(scratch: string): Promise<string[]> {
  await execute(process.execPath, ["pm", "pack", "--destination", scratch, "--quiet"], { cwd: ROOT, timeout: HANG_MS });
  const archive = (await readdir(scratch)).find(name => name.endsWith(".tgz"));
  if (!archive) throw new Error("bun pm pack wrote no archive");
  await execute("tar", ["-xzf", join(scratch, archive), "-C", scratch], { timeout: HANG_MS });
  const { stdout } = await execute("tar", ["-tzf", join(scratch, archive)], { timeout: HANG_MS });
  return stdout.trim().split("\n");
}

const LICENSES = ["third_party/**/LICENSE*", "third_party/licenses/*", "third_party/intl/licenses/*", "crates/bunwasm-runtime/generated/builtins/LICENSE.md"];
const licenses = (): string[] => LICENSES.flatMap(pattern => {
  const found = Array.from(new Bun.Glob(pattern).scanSync(ROOT));
  if (found.length === 0) throw new Error(`No license is at ${pattern}`);
  return found;
});

/** The packed files as an installed package, beside the packages that it asks its consumer for. */
async function installPacked(scratch: string): Promise<void> {
  const modules = join(scratch, "node_modules");
  const { peerDependencies } = JSON.parse(await readFile(join(scratch, "package/package.json"), "utf8")) as { peerDependencies: Record<string, string> };
  await mkdir(modules);
  await symlink(join(scratch, "package"), join(modules, "bun-wasm"));
  for (const name of Object.keys(peerDependencies).concat("@types")) {
    await mkdir(dirname(join(modules, name)), { recursive: true });
    await symlink(join(ROOT, "node_modules", name), join(modules, name));
  }
}

test("the packed package type-checks, bundles and resolves for its consumers, without programs or pages", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "bun-wasm-payload-"));
  try {
    const files = await pack(scratch);
    for (const name of ["sw.js", "relay.html", "bootstrap.html", "top.html"]) expect(files).toContain(`package/dist/package/preview-origin/${name}`);
    for (const entry of ["index", "program-adapter", "preview-origins"]) expect(files).toContain(`package/dist/package/${entry}.js`);
    // The programs have code of others in them, so its licenses come along.
    for (const name of licenses()) expect(files).toContain(`package/${name}`);
    expect(files.filter(name => /\.js\.map$|\.wasm(?:\.gz|\.br)?$|\/web\/src\/(?:main|playground)/.test(name))).toEqual([]);

    await installPacked(scratch);
    await writeFile(join(scratch, "consumer.ts"), CONSUMER);
    await writeFile(join(scratch, "adapter.ts"), 'import "bun-wasm/adapter";\n');
    // The archive itself with its peers: no aliases, no exclusions, no filters.
    await execute("node", [join(ROOT, "node_modules/typescript/bin/tsc"), "--module", "NodeNext", "--moduleResolution", "NodeNext",
      "--target", "ES2022", "--lib", "ES2024,DOM,DOM.Iterable,WebWorker", "--types", "bun", "--strict", "--noUncheckedIndexedAccess",
      "--skipLibCheck", "--noEmit", "--allowImportingTsExtensions", "consumer.ts", "adapter.ts"], { cwd: scratch, timeout: HANG_MS });
    // A bundler that isn't Bun finds every file of the adapter in the archive.
    const output = join(scratch, "output");
    await build({ configFile: false, root: scratch, logLevel: "error", build: { outDir: output, minify: false,
      rolldownOptions: { input: { consumer: join(scratch, "consumer.ts"), adapter: join(scratch, "adapter.ts") }, preserveEntrySignatures: "strict", output: { entryFileNames: "[name].js" } } } });
    expect(await readFile(join(output, "adapter.js"), "utf8")).not.toMatch(/from\s*"bun-wasm/);

    await writeFile(join(scratch, "where.mjs"), 'console.log(import.meta.resolve("bun-wasm"));\n');
    const resolved = async (runtime: string) => (await execute(runtime, ["where.mjs"], { cwd: scratch, timeout: HANG_MS })).stdout.trim();
    expect(await resolved("node")).toEndWith("/dist/package/index.js");
    expect(await resolved(process.execPath)).toEndWith("/src/index.ts");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
