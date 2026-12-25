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
