/** Exercise the installer's transactions with a real browser runtime before the shell uses the result. */
import type { Runtime } from "@waffle-os/runtime";
import { ProgramConflictError } from "@waffle-os/runtime/programs";
import { installBun, type InstallBunOptions } from "../../src/install-bun.js";

export const INSTALL_CASE = "install-bun";
const BIN = "/opt/bin";
const NAMES = ["bun", "bunx", "node", "nodejs"].map(name => `${BIN}/${name}`);
const FILES = NAMES.concat("/usr/lib/bun/bun-pm", "/usr/lib/bun/bun-tools");
const KEEP = "other program";

async function expectAbsent(runtime: Runtime, except?: string) {
  for (const path of FILES) {
    if (path !== except && await runtime.filesystem.lookup(path)) throw new Error("left behind: " + path);
  }
}

async function expectConflict(runtime: Runtime, options: InstallBunOptions, path: string) {
  try {
    await installBun(runtime, options);
  } catch (error) {
    if (error instanceof ProgramConflictError && error.path === path) return;
    throw error;
  }
  throw new Error("accepted a collision at " + path);
}

export async function checkInstallation(runtime: Runtime, options: InstallBunOptions) {
  const fs = runtime.filesystem;
  const here = { ...options, binDir: BIN };
  await fs.mkdirp(BIN);
  await fs.mkdirp("/usr/lib/bun");
  for (const path of FILES) {
    await fs.writeFile(path, KEEP);
    await expectConflict(runtime, here, path);
    if (await fs.readText(path) !== KEEP) throw new Error("replaced: " + path);
    await expectAbsent(runtime, path);
    await fs.remove(path);
  }
  const first = await installBun(runtime, here);
  await expectConflict(runtime, here, BIN + "/bun");
  await Promise.all([first.remove(), first.remove()]);
  await expectAbsent(runtime);
  await installBun(runtime, here);
}
