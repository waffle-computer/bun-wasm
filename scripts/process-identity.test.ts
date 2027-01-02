import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInContext } from "node:vm";
import { prepareSourceRuntime, SOURCE_BUILD_HANG_CAP_MS, sourceRuntime } from "./fixtures/stream-consumers-runtime.ts";

const scratch = mkdtempSync(join(tmpdir(), "bun-wasm-process-identity-"));
beforeAll(() => prepareSourceRuntime(scratch), SOURCE_BUILD_HANG_CAP_MS);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

test("process.pid is a plain property, and process.ppid asks for the parent of now", () => {
  const pair: [number, number] = [73, 19];
  const { context } = sourceRuntime(scratch, { processIdentity: () => pair });
  expect(runInContext("[process.pid, process.ppid]", context)).toEqual([73, 19]);
  pair[1] = 1;
  expect(runInContext("[process.pid, process.ppid]", context)).toEqual([73, 1]);
  expect(runInContext('typeof Object.getOwnPropertyDescriptor(process, "ppid").get', context)).toBe("function");
  expect(runInContext('Object.getOwnPropertyDescriptor(process, "pid")', context))
    .toEqual({ value: 73, writable: true, enumerable: true, configurable: true });
  runInContext("process.pid = 83", context);
  expect(runInContext("process.pid", context)).toBe(83);
});

test("an identity bridge error aborts process construction without a constant fallback", () => {
  expect(() => sourceRuntime(scratch, { processIdentity() { throw new Error("invalid admitted pair"); } }))
    .toThrow("invalid admitted pair");
});

test("a signal goes to the process it names, the caller's own included", () => {
  const signals: [number, number][] = [];
  const { context } = sourceRuntime(scratch, {
    processIdentity: () => [73, 19],
    procKill(pid, signal) { signals.push([pid, signal]); return pid === 91 ? -71 : 0; },
  });
  expect(runInContext("process.kill(process.pid, 0)", context)).toBe(true);
  expect(runInContext("process.kill(process.pid, 15)", context)).toBe(true);
  expect(runInContext("process.kill(process.ppid, 'SIGUSR1')", context)).toBe(true);
  expect(() => runInContext("process.kill(91, 0)", context)).toThrow("kill ESRCH");
  expect(signals).toEqual([[73, 0], [73, 15], [19, 10], [91, 0]]);
});
