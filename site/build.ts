/**
 * Builds the public site into site/dist: the sandbox at the root and the playground under /playground/. Both use the
 * runtime's files and Bun's programs at the root, so these are there once.
 */
import { appendFileSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { templates } from "../sandbox/src/template-catalog";
import { publicSettings } from "../scripts/public-build";
import { RUNTIME_FILES } from "../scripts/runtime-files";
import { brotliQuality } from "../scripts/stage-guest-wasm";
import { origin } from "./live-checks";

const root = resolve(import.meta.dir, "..");
const out = join(import.meta.dir, "dist");

async function run(app: string, cmd: string[]): Promise<void> {
  // Bun.spawn does not pass on what this script has set in process.env by itself.
  const proc = Bun.spawn(cmd, { cwd: join(root, app), env: process.env, stdout: "inherit", stderr: "inherit" });
  if ((await proc.exited) !== 0) throw new Error(`${app}: ${cmd.join(" ")} failed`);
}

async function build(app: string): Promise<void> {
  await run(app, ["bun", "install", "--frozen-lockfile"]);
  await run(app, ["bun", "run", "build"]);
}

// Deployed guests ship Brotli quality 11 unless overridden; an invalid override fails before any build starts.
process.env.BUN_WASM_BROTLI_QUALITY ??= "11";
brotliQuality();
Object.assign(process.env, await publicSettings());
// The site copies sandbox/dist and web/dist, so the apps have to be built there. An empty value and not a deleted one, so
// that an app's own .env file cannot set it again (scripts/app-output.ts).
process.env.BUN_WASM_APP_OUT = "";
// The public site never ships a guest with debug names. Set the profiling override to "0"
// instead of deleting it: a variable the app builds find unset could be loaded from their own
// .env files, while an explicit value wins (scripts/wasm-name-sections.ts).
process.env.BUN_WASM_KEEP_NAMES = "0";
// The site's previews run on bun-wasm's own preview Worker, so the pages take its domain. Assigned, not
// defaulted, so a shell that exported another preview domain cannot point the site at someone else's hosts.
const previewWorker = Bun.JSONC.parse(await Bun.file(join(import.meta.dir, "wrangler.preview.jsonc")).text()) as { vars: { PREVIEW_DOMAIN: string } };
process.env.BUN_WASM_PREVIEW_ORIGIN = previewWorker.vars.PREVIEW_DOMAIN;
process.env.BUN_WASM_SITE = origin;
// Quality 11 is about 13% smaller than the quick default (scripts/stage-guest-wasm.ts). Both apps
// stage the same guests, so they share one cache.
const compressionCache = mkdtempSync(join(tmpdir(), "bun-wasm-site-brotli-"));
process.env.BUN_WASM_COMPRESSION_CACHE = compressionCache;
try {
  await build("sandbox");
  await build("web");
} finally {
  rmSync(compressionCache, { recursive: true, force: true });
}
rmSync(out, { recursive: true, force: true });
cpSync(join(root, "sandbox/dist"), out, { recursive: true });
const playground = join(out, "playground");
cpSync(join(root, "web/dist"), playground, { recursive: true });
const shared = RUNTIME_FILES.concat("_headers", Array.from(new Bun.Glob("*.wasm*").scanSync(playground)));
for (const name of shared) rmSync(join(playground, name), { recursive: true, force: true });
// Cloudflare allows one splat per rule, so the rules for the playground's hashed files are spelled out.
const immutable = "  Cache-Control: public, max-age=31536000, immutable\n";
appendFileSync(join(out, "_headers"), "\n/playground/\n  Cache-Control: no-store\n/playground/index.html\n  Cache-Control: no-store\n"
  + `/playground/entry-*\n${immutable}/playground/chunks/*.js\n${immutable}`);
// Source maps stay local; the public site doesn't need them.
for (const map of new Bun.Glob("**/*.map").scanSync(out)) rmSync(join(out, map));
const revision = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: root });
if (revision.exitCode !== 0) throw new Error("Cannot identify the site source commit");
const waffle = await Bun.file(join(root, "sandbox/node_modules/waffle/package.json")).json();
await Bun.write(join(out, "deployment.json"), JSON.stringify({
  sourceCommit: revision.stdout.toString().trim(),
  waffleVersion: waffle.version,
  templates: templates.map(({ id, label, file, editorFile }) => ({ id, label, file, editorFile })),
}, null, 2));
console.log(`site: ${out}`);
