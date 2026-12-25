import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildGraph, loadedFirst } from "../../scripts/page-build";

// Each test bundles a whole page. The limit only catches a build that hangs.
setDefaultTimeout(120_000);

async function graphOf(app: string) {
  const scratch = await mkdtemp(join(tmpdir(), "bun-wasm-page-graph-"));
  try {
    return await buildGraph(join(import.meta.dir, "../..", app, "src/main.ts"), scratch);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

type Graph = Awaited<ReturnType<typeof graphOf>>;
const sourcesOf = ({ outputs }: Graph, names: readonly string[]) => names.flatMap(name => Object.keys(outputs[name]!.inputs));

test("the sandbox loads the languages HTML and CSS only when a file needs them", async () => {
  const graph = await graphOf("sandbox");
  const first = sourcesOf(graph, loadedFirst(graph.start, graph.outputs));
  const all = sourcesOf(graph, Object.keys(graph.outputs));
  expect(first.some(source => source.includes("@codemirror/lang-javascript/"))).toBe(true);
  for (const language of ["html", "css"]) {
    expect(first.filter(source => source.includes(`/lang-${language}/`) || source.includes(`@lezer/${language}/`))).toEqual([]);
    expect(all.some(source => source.includes(`@codemirror/lang-${language}/`))).toBe(true);
  }
});

for (const app of ["web", "sandbox"]) test(`the page of ${app} has the runtime once, and nothing of Bun's adapter`, async () => {
  const graph = await graphOf(app);
  const sources = sourcesOf(graph, Object.keys(graph.outputs));
  const systems = sources.filter(source => source.endsWith("/kernel/page/system.ts"));
  expect(systems).toHaveLength(1);
  expect(sources.filter(source => /\/(?:engine-host\.js|program-adapter\.ts)$/.test(source))).toEqual([]);
});
