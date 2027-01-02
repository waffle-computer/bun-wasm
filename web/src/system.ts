/** A Waffle runtime with Bun in it, for the pages of this site. */
import { createRuntime, type Runtime, type RuntimeOptions } from "waffle";
import { installBun } from "../../src/install-bun";
import { ADAPTER_PATH } from "../../scripts/runner-policy";
import { publishedPrograms } from "./programs";
import { systemPrograms } from "./system-programs";

export interface SystemOptions {
  readonly filesystem: RuntimeOptions["filesystem"];
  readonly onStartupStage?: RuntimeOptions["onStartupStage"];
  readonly signal?: AbortSignal;
}

/** Where the site has the runtime's own files. Whatever starts one of its Workers has to say so. */
export const RUNTIME_PLACE = { files: "/" } as const satisfies Pick<RuntimeOptions, "files">;

/** Bun is loaded meanwhile, because every visitor runs it. `prepare` writes the files that have to be there before. */
export async function startSystem({ filesystem, onStartupStage, signal }: SystemOptions, prepare: (files: Runtime["filesystem"]) => Promise<unknown>): Promise<Runtime> {
  const runtime = createRuntime({ ...RUNTIME_PLACE, filesystem, onStartupStage, programs: { onDemand: [systemPrograms()] } });
  try {
    await runtime.filesystem.ready(signal);
    await Promise.all([
      prepare(runtime.filesystem),
      runtime.programs.ready,
      installBun(runtime, { adapter: new URL(ADAPTER_PATH, location.href), programs: publishedPrograms(), preload: true }),
    ]);
    return runtime;
  } catch (error) {
    await runtime.dispose().catch(() => {});
    throw error;
  }
}
