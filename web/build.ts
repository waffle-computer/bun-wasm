/**
 * Builds the playground into web/dist as plain static files.
 *
 *   BUN_WASM_GUESTS     the folder of bun-browser.wasm, bun-pm.wasm and bun-tools.wasm, each with its receipt. ../dist
 *   WAFFLE_PROGRAMS     the folder of the system's programs with their manifest.json. ../dist/programs
 *   BUN_WASM_APP_OUT    builds somewhere else
 */
import { rm } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { appOutput } from "../scripts/app-output";
import { installedRuntime, oneRuntime, writeRuntimeFiles } from "../scripts/runtime-files";
import { brotliQuality, sha256, writeGuestTwins } from "../scripts/stage-guest-wasm";
import { settleAll } from "../scripts/stage-wasm-sidecars";
import { assertShippedGuestHasNoNames, keepNamesRequested } from "../scripts/wasm-name-sections";
import { templateFiles } from "../sandbox/template-files";
import type { PreparedReceipt } from "../src/program-files";
import { previewOriginStartup, writePreviewOriginAssets } from "./preview-origin-build";
import type { PublishedProgram, PublishedPrograms } from "./src/playground/programs";
import { projectTemplates } from "./src/playground/project-templates";

const here = import.meta.dir;
const out = appOutput(here);
const guests = resolve(here, process.env.BUN_WASM_GUESTS ?? "../dist");
const programs = resolve(here, process.env.WAFFLE_PROGRAMS ?? "../dist/programs");
const runtime = installedRuntime(here);
const KIB = 1024;

/** The page's script and style. Their names change with what is in them, so a browser may keep them. */
async function buildPage(): Promise<{ readonly script: string; readonly style: string }> {
  const built = await Bun.build({
    entrypoints: [join(here, "src/main.ts")],
    outdir: out, target: "browser", format: "esm", splitting: true, minify: true, sourcemap: "linked",
    naming: { entry: "entry-[name]-[hash].[ext]", chunk: "chunks/[name]-[hash].[ext]", asset: "[name]-[hash].[ext]" },
    jsx: { runtime: "automatic", importSource: "@remix-run/component" },
    plugins: [oneRuntime({ runtime })],
  });
  if (!built.success) throw new AggregateError(built.logs, "The page did not build");
  const own = built.outputs.filter(({ path }) => basename(path).startsWith("entry-main-")).map(({ path }) => relative(out, path));
  const script = own.find(name => name.endsWith(".js")), style = own.find(name => name.endsWith(".css"));
  if (!script || !style) throw new Error("The page needs a script and a style");
  for (const { path, size } of built.outputs) console.log(`${relative(out, path)}  ${(size / KIB).toFixed(0)} KB`);
  return { script, style };
}

/** Writes it compressed only: some hosts take no file as large as the plain one. */
async function publishProgram(name: string): Promise<PublishedProgram | undefined> {
  const file = Bun.file(join(guests, `${name}.wasm`));
  if (!await file.exists()) return void console.warn(`${name}.wasm: not in ${guests}, so the page is built without it`);
  const bytes = await file.bytes();
  assertShippedGuestHasNoNames(`${name}.wasm`, bytes, keepNamesRequested());
  const prepared = await Bun.file(join(guests, `${name}.prepared.json`)).json() as PreparedReceipt;
  const build = sha256(bytes);
  if (prepared.output.sha256 !== build) throw new Error(`${name}.wasm is not what its receipt says: prepare it again`);
  await writeGuestTwins(join(out, `${name}.wasm`), bytes, build);
  return { file: { url: `./${name}.wasm`, sha256: build, bytes: bytes.length }, prepared };
}

async function publishPrograms(): Promise<PublishedPrograms> {
  const [bun, packageManager, tools] = await settleAll(["bun-browser", "bun-pm", "bun-tools"].map(publishProgram));
  return { bun, packageManager, tools };
}

/** Answers the hash of each project's file. */
async function publishTemplates(): Promise<Readonly<Record<string, string>>> {
  const builds = projectTemplates.map(async ({ directory, file }): Promise<[string, string]> => {
    const files = await templateFiles(resolve(here, "../sandbox", directory));
    const bytes = new TextEncoder().encode(JSON.stringify({ files }));
    await Bun.write(join(out, file), bytes);
    return [file, sha256(bytes)];
  });
  return Object.fromEntries(await settleAll(builds));
}

// An invalid setting fails before the build of last time is removed.
brotliQuality();
await rm(out, { recursive: true, force: true });
const page = await buildPage();
const [published, templates] = await settleAll<unknown>([
  publishPrograms(), publishTemplates(), writeRuntimeFiles(out, { runtime, programs }), writePreviewOriginAssets(out),
  Bun.write(join(out, "_headers"), Bun.file(join(here, "_headers"))),
]);
/** No text in it can end the script that it stands in. */
const literal = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\u003c");
const startup = `${previewOriginStartup()}globalThis.__bunwasmPrograms=${literal(published)};globalThis.__bunwasmBuilds=${literal(templates)}`;
const html = await Bun.file(join(here, "index.html")).text();
await Bun.write(join(out, "index.html"), html
  .replace("<head>", `<head><script>${startup}</script>`)
  .replace("./main.css", `./${page.style}`)
  .replace("./main.js", `./${page.script}`));
