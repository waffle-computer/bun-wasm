/** The files of a new workspace. */
import type { Runtime } from "waffle";
import { examples, HOME } from "../examples";
import { fetchTemplateSources, writeTemplateSources } from "../../../sandbox/src/template";
import type { ProjectTemplate } from "./project-templates";
import { SHELL_START, SHELL_START_FILE } from "./shell";

type Files = Runtime["filesystem"];

/** The marker comes last, so files that a closed page left half written are written again. What is deleted later stays deleted. */
async function writeExamples(files: Files): Promise<void> {
  const marker = `${HOME}/.bunwasm-initialized`;
  if (await files.lookup(marker)) return;
  await files.remove(HOME);
  for (const [name, source] of Object.entries(examples)) await files.writeFile(`${HOME}/${name}`, source);
  await files.mkdirp(marker);
  await files.sync();
}

/** Without a template a new workspace gets the examples. */
export async function prepareWorkspace(files: Files, template: ProjectTemplate | undefined, signal?: AbortSignal): Promise<void> {
  await files.writeFile(SHELL_START_FILE, SHELL_START);
  if (!template) return writeExamples(files);
  await writeTemplateSources(files, HOME, await fetchTemplateSources(template.file, { signal }));
}

const FileRank = { Demo: 0, Source: 1, Generated: 2 } as const;
const BINARY = /\.(sqlite3?|db|wasm|png|jpe?g|gif|webp|ico|woff2?|ttf|zip|gz|br)$/i;
const GENERATED = /^(dist|out|build|node_modules)\//;

export function isGenerated(path: string): boolean {
  return GENERATED.test(path.slice(HOME.length + 1));
}

/**
 * Tab order: the active demo's file first, then sources alphabetically, then generated output
 * (dist/ and similar) last. Binary files are left out unless one is open.
 */
export function orderFiles(files: readonly string[], first: string | undefined, open: string): string[] {
  const shown = files.filter(path => path === open || !BINARY.test(path));
  function rank(path: string) {
    if (path === first) return FileRank.Demo;
    return isGenerated(path) ? FileRank.Generated : FileRank.Source;
  }
  return shown.toSorted((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}
