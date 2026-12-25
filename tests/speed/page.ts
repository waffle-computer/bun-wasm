/** A page that does nothing but start Bun, as an app does. */
import { createRuntime } from "@waffle-os/runtime";
import { type BunProgram, installBun } from "../../src/install-bun.js";
import { HOME, REGISTRY_HOST, type SpeedPage } from "./contract.js";

const OUTPUT = { limitBytes: 1024 * 1024 };

async function program(name: string): Promise<BunProgram> {
  return {
    source: async () => new Uint8Array(await (await fetch(`/guests/${name}.wasm`)).arrayBuffer()),
    prepared: await (await fetch(`/guests/${name}.prepared.json`)).json() as BunProgram["prepared"],
  };
}
const textOf = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

const runtime = createRuntime({ onError: error => console.error(error) });
await runtime.filesystem.ready();
await installBun(runtime, {
  adapter: new URL("/bun-adapter.js", location.href),
  programs: { bun: await program("bun-browser"), packageManager: await program("bun-pm") },
  rewritePackageUrl: ({ url }) => url.replace(`//${REGISTRY_HOST}:`, "//127.0.0.1:"),
});
const speed: SpeedPage = {
  write: (path, text) => runtime.filesystem.writeFile(path, text),
  async bun(args) {
    const start = performance.now();
    const { exit, stdout, stderr } = await runtime.run("/usr/bin/bun", args, {
      cwd: HOME, env: { PATH: "/usr/bin:/bin", HOME }, stdout: OUTPUT, stderr: OUTPUT,
    });
    return { ms: performance.now() - start, status: exit?.status ?? -1, output: textOf(stdout.bytes) + textOf(stderr.bytes) };
  },
};
Object.assign(globalThis, { speed });
