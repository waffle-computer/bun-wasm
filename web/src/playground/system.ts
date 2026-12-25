/** The system behind the playground: a Waffle runtime with Bun, a shell's start file, and the visitor's files. */
import { createRuntime, type Runtime, type RuntimeOptions } from "waffle";
import { installBun } from "../../../src/install-bun";
import { examples, HOME } from "../examples";
import { fetchTemplateSources, writeTemplateSources } from "../../../sandbox/src/template";
import type { ProjectTemplate } from "./project-templates";
import { publishedPrograms } from "./programs";
import { SHELL_START, SHELL_START_FILE } from "./shell";

type Files = Runtime["filesystem"];

export interface SystemOptions {
  readonly filesystem: RuntimeOptions["filesystem"];
  readonly onStartupStage?: RuntimeOptions["onStartupStage"];
  readonly signal?: AbortSignal;
  /** The project of a new workspace. Without one it gets the examples. */
  readonly template?: ProjectTemplate;
}

const ADAPTER = "/bun-adapter.js";

/** The marker comes last, so files that a closed page left half written are written again. What is deleted later stays deleted. */
async function writeExamples(files: Files): Promise<void> {
  const marker = `${HOME}/.bunwasm-initialized`;
  if (await files.lookup(marker)) return;
  await files.remove(HOME);
  for (const [name, source] of Object.entries(examples)) await files.writeFile(`${HOME}/${name}`, source);
  await files.mkdirp(marker);
  await files.sync();
}

async function writeProject(files: Files, template: ProjectTemplate | undefined, signal?: AbortSignal): Promise<void> {
  if (!template) return writeExamples(files);
  await writeTemplateSources(files, HOME, await fetchTemplateSources(template.file, { signal }));
}

/** Resolves when a shell can start in it. Bun itself is loaded when somebody first runs it. */
export async function startSystem({ filesystem, onStartupStage, signal, template }: SystemOptions): Promise<Runtime> {
  const runtime = createRuntime({ filesystem, onStartupStage });
  try {
    const files = runtime.filesystem;
    await files.ready(signal);
    await Promise.all([
      files.writeFile(SHELL_START_FILE, SHELL_START),
      writeProject(files, template, signal),
      installBun(runtime, { adapter: new URL(ADAPTER, location.href), programs: publishedPrograms() }),
    ]);
    return runtime;
  } catch (error) {
    await runtime.dispose().catch(() => {});
    throw error;
  }
}
