/**
 * Builds a page that has a system with Bun in it into `<app>/dist`, as plain static files.
 *
 *   BUN_WASM_GUESTS     the folder of bun-browser.wasm, bun-pm.wasm and bun-tools.wasm, each with its receipt. dist
 *   WAFFLE_PROGRAMS     the folder of the system's programs with their manifest.json. dist/programs
 *   BUN_WASM_KIT        a local kit, which has both and the runtime. See local-kit.ts
 *   BUN_WASM_APP_OUT    builds somewhere else
 *   BUN_WASM_SITE       the address where a static host serves it, for the policy in _headers. The one of web/serve.ts,
 *                       which sends a policy for whatever address it has
 */
import { rm } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { templateFiles } from "../sandbox/template-files";
import type { PreparedReceipt } from "../src/program-files";
import { previewOriginStartup, writePreviewOriginAssets } from "../web/preview-origin-build";
import type { PublishedProgram, PublishedPrograms } from "../web/src/programs";
import { appOutput } from "./app-output";
import { localKit } from "./local-kit";
import { pageBuild } from "./page-build";
import { runnerRule } from "./runner-policy";
import { installedRuntime, writeRuntimeFiles } from "./runtime-files";
import { brotliQuality, sha256, writeGuestTwins } from "./stage-guest-wasm";
import { settleAll } from "./stage-wasm-sidecars";
import { assertShippedGuestHasNoNames, keepNamesRequested } from "./wasm-name-sections";

export interface App {
  /** The folder with its index.html and src/main.ts. */
  readonly folder: string;
  /** The projects that it offers: each folder in sandbox/, and the name of the file that has it on the site. */
  readonly templates: readonly { readonly directory: string; readonly file: string }[];
}

const ROOT = join(import.meta.dir, "..");
const kit = localKit();
const guests = resolve(process.env.BUN_WASM_GUESTS ?? kit?.guests ?? join(ROOT, "dist"));
const programs = resolve(process.env.WAFFLE_PROGRAMS ?? kit?.programs ?? join(ROOT, "dist/programs"));
const site = process.env.BUN_WASM_SITE || "http://localhost:4173";
const KIB = 1024;

/** The page's script and style. */
async function buildPage(folder: string, out: string, runtime: string): Promise<{ readonly script: string; readonly style: string }> {
  const built = await Bun.build({ ...pageBuild(join(folder, "src/main.ts"), runtime), outdir: out, sourcemap: "linked" });
  if (!built.success) throw new AggregateError(built.logs, "The page did not build");
  const own = built.outputs.filter(({ path }) => basename(path).startsWith("entry-main-")).map(({ path }) => relative(out, path));
  const script = own.find(name => name.endsWith(".js")), style = own.find(name => name.endsWith(".css"));
  if (!script || !style) throw new Error("The page needs a script and a style");
  for (const { path, size } of built.outputs) console.log(`${relative(out, path)}  ${(size / KIB).toFixed(0)} KB`);
  return { script, style };
}

/** Writes it compressed only: some hosts take no file as large as the plain one. */
async function publishProgram(name: string, out: string): Promise<PublishedProgram | undefined> {
  const file = Bun.file(join(guests, `${name}.wasm`));
  if (!await file.exists()) return void console.warn(`${name}.wasm: not in ${guests}, so the page is built without it`);
  const bytes = await file.bytes();
  assertShippedGuestHasNoNames(`${name}.wasm`, bytes, keepNamesRequested());
  const prepared = await Bun.file(join(guests, `${name}.prepared.json`)).json() as PreparedReceipt;
  const build = sha256(bytes);
  if (prepared.output.sha256 !== build) throw new Error(`${name}.wasm is not what its receipt says: prepare it again`);
  await writeGuestTwins(join(out, `${name}.wasm`), bytes, build);
  return { file: { url: `/${name}.wasm`, sha256: build, bytes: bytes.length }, prepared };
}

async function publishPrograms(out: string): Promise<PublishedPrograms> {
  const [bun, packageManager, tools] = await settleAll(["bun-browser", "bun-pm", "bun-tools"].map(name => publishProgram(name, out)));
  return { bun, packageManager, tools };
}

/** Answers the hash of each project's file. */
async function publishTemplates(templates: App["templates"], out: string): Promise<Readonly<Record<string, string>>> {
  const builds = templates.map(async ({ directory, file }): Promise<[string, string]> => {
    const files = await templateFiles(join(ROOT, "sandbox", directory));
    const bytes = new TextEncoder().encode(JSON.stringify({ files }));
    await Bun.write(join(out, file), bytes);
    return [file, sha256(bytes)];
  });
  return Object.fromEntries(await settleAll(builds));
}

/** With another address than the real one, the runner can't load Bun's adapter, and no program starts. */
async function writeHostRules(out: string): Promise<void> {
  await Bun.write(join(out, "_headers"), await Bun.file(join(ROOT, "web/_headers")).text() + runnerRule(site));
}

/** No text in it can end the script that it stands in. */
const literal = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\u003c");

export async function buildApp({ folder, templates }: App): Promise<void> {
  const out = appOutput(folder);
  const runtime = installedRuntime(folder);
  // An invalid setting fails before the build of last time is removed.
  brotliQuality();
  await rm(out, { recursive: true, force: true });
  const page = await buildPage(folder, out, runtime);
  const [published, builds, later] = await settleAll<unknown>([
    publishPrograms(out), publishTemplates(templates, out), writeRuntimeFiles(out, { runtime, programs }), writePreviewOriginAssets(out),
    writeHostRules(out),
  ]);
  const startup = `${previewOriginStartup()}globalThis.__bunwasmPrograms=${literal(published)};globalThis.__bunwasmBuilds=${literal(builds)};globalThis.__bunwasmSystemPrograms=${literal(later)}`;
  const html = await Bun.file(join(folder, "index.html")).text();
  await Bun.write(join(out, "index.html"), html
    .replace("<head>", `<head><script>${startup}</script>`)
    .replace("./main.css", `./${page.style}`)
    .replace("./main.js", `./${page.script}`));
}
