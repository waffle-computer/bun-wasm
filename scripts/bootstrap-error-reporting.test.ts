import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { bootstrapFailure } from "../web/src/bootstrap-failure";

const source = readFileSync(new URL("../web/src/engine-host.js", import.meta.url), "utf8")
  .replace(/^import .*;\n/gm, "")
  .replace("export function startEngineHost", "function startEngineHost");
const EngineHost = runInNewContext(source + "\nEngineHost;", {
  TextEncoder, TextDecoder, URL, Blob, setTimeout, clearTimeout, queueMicrotask, Atomics,
  hostCrypto: () => undefined, bootstrapFailure,
});
const message = "original bootstrap failure";
const header = "TypeError: " + message;
const frame = "bootstrap@bun-wasm:bootstrap:42:7";
const error = { name: "TypeError", message };

for (const [thrown, expected] of [
  [{ ...error, stack: frame }, header + "\n" + frame],
  [{ ...error, stack: header + "\n    at bootstrap (bun-wasm:bootstrap:42:7)" }, header + "\n    at bootstrap (bun-wasm:bootstrap:42:7)"],
  [error, header],
  [{ ...error, get stack() { throw Error("stack getter"); } }, header],
  [{ ...error, stack: frame, get message() { throw Error("message getter"); } }, "TypeError\n" + frame],
  ["original string failure", "original string failure"],
  [{}, "[object Object]"],
  [null, "null"],
] as const) {
  test(`browser bootstrap reports ${expected} before exiting with status 70`, () => {
    let stderr = "";
    const host = Object.assign(Object.create(EngineHost.prototype), {
      wasm: { describe: () => ({}) }, o: { modules: true }, buildNative: () => ({}),
      evalPolyfill: () => () => { throw thrown; },
      transfer: (value: unknown) => { expect(value).toBe(thrown); return false; },
      writeErr: (text: string) => { stderr += text; },
      exit: (code: number) => code,
    });
    expect(host.start()).toBe(70);
    expect(stderr).toBe(`bun-wasm: bootstrap failed: ${expected}\n`);
    expect(host.internal).toBeUndefined();
  });
}
