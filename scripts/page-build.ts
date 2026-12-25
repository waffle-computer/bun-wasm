import { join, resolve } from "node:path";
import { installedRuntime, oneRuntime } from "./runtime-files";

/** How a page is bundled. Names change with what is in them, so a browser may keep the files. */
export const pageBuild = (entry: string, runtime: string) => ({
  entrypoints: [entry],
  target: "browser", format: "esm", splitting: true, minify: true,
  naming: { entry: "entry-[name]-[hash].[ext]", chunk: "chunks/[name]-[hash].[ext]", asset: "[name]-[hash].[ext]" },
  jsx: { runtime: "automatic", importSource: "@remix-run/component" },
  plugins: [oneRuntime({ runtime })],
} as const satisfies Omit<Bun.BuildConfig, "entrypoints" | "plugins"> & { entrypoints: readonly string[]; plugins: readonly Bun.BunPlugin[] });

export type PageOutputs = NonNullable<Bun.BuildOutput["metafile"]>["outputs"];

/** Builds the page of an app into `outdir`. Answers the names of its files as the build reports them, and which one starts it. */
export async function buildGraph(source: string, outdir: string): Promise<{ readonly start: string; readonly outputs: PageOutputs }> {
  const built = await Bun.build({ ...pageBuild(source, installedRuntime(join(source, "../.."))), outdir, metafile: true });
  if (!built.success || !built.metafile) throw new AggregateError(built.logs, `${source} did not build`);
  const { outputs } = built.metafile;
  const start = Object.keys(outputs).find(name => resolve(outputs[name]!.entryPoint ?? "") === source);
  if (!start) throw new Error(`The build of ${source} doesn't say which file is its entry`);
  return { start, outputs };
}

const STATIC = "import-statement";
/** The build names a file with and without `./`. */
const plain = (name: string): string => name.replace(/^\.\//, "");

/** The scripts that a page has to load before its first line runs. */
export function loadedFirst(start: string, outputs: PageOutputs): string[] {
  const names = new Map(Object.keys(outputs).map(name => [plain(name), name]));
  const found = new Set([start]);
  for (const name of found) {
    const needed = outputs[name]!.imports.filter(({ kind }) => kind === STATIC).map(({ path }) => names.get(plain(path)));
    for (const next of needed) if (next) found.add(next);
  }
  return Array.from(found);
}
