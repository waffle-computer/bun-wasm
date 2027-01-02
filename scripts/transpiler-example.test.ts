import { expect, test } from "bun:test";
import { join } from "node:path";

// The example may need a cold Wasm build on a busy runner.
const hangCap = 20 * 60 * 1000;
test("the transpiler example runs generated code and emits source maps and await hooks", () => {
  const result = Bun.spawnSync(["bash", join(import.meta.dir, "test-transpiler-example.sh")], {
    stdout: "inherit", stderr: "inherit", timeout: hangCap,
  });
  expect(result.exitCode).toBe(0);
}, hangCap);
