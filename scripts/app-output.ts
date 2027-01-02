import { join, resolve } from "node:path";

/**
 * Where an app build (web/build.ts, sandbox/build.ts) writes: BUN_WASM_APP_OUT when it names a
 * directory, else the app's own dist. An empty or blank value means the default, so
 * scripts/public-build.ts can pin it empty and no app `.env` file can redirect a public build. A named path is used exactly
 * as given, spaces included, since the build removes it first.
 */
export function appOutput(app: string, env: NodeJS.ProcessEnv = process.env): string {
  const override = env.BUN_WASM_APP_OUT;
  return override?.trim() ? resolve(override) : join(app, "dist");
}
