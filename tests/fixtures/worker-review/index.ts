import assert from "node:assert/strict";
import { workerReviewCases } from "./cases.ts";

// Each case needs its own parent process for exit and uncaughtException handlers.
for (const { name, code, exit, output, error, timeout } of workerReviewCases) {
  const child = Bun.spawn([process.execPath, "-e", code], { stdout: "pipe", stderr: "pipe", timeout });
  const [status, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  const diagnostic = `${name} (exit ${status})\n${stdout}\n${stderr}`;
  assert.equal(status, exit, diagnostic);
  assert.deepEqual(stdout.trimEnd().split("\n"), output, diagnostic);
  if (error) assert.ok(stderr.includes(error), diagnostic);
  console.log(name);
}
