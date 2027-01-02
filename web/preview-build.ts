import { join } from "node:path";

const WEBSOCKET = join(import.meta.dir, "../crates/bunwasm-runtime/src/js/websocket.ts");

/** The script that a preview origin puts into its pages: the runtime's WebSocket, cookies and reports about the frame. */
export async function previewOriginShimScript(): Promise<string> {
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, "src/preview-origin/page-shim.ts")],
    target: "browser", format: "iife", minify: true,
    plugins: [{
      name: "runtime-websocket-factory",
      setup(build) {
        build.onResolve({ filter: /^bun-wasm:websocket$/ }, () => ({ path: WEBSOCKET }));
        build.onLoad({ filter: /bunwasm-runtime\/src\/js\/websocket\.ts$/ }, async ({ path }) => ({
          contents: `export default ${await Bun.file(path).text()}`,
          loader: "ts",
        }));
      },
    }],
  });
  if (!result.success) throw new Error(`Preview WebSocket build failed: ${result.logs.map(log => log.message).join("\n")}`);
  return result.outputs[0]!.text();
}
