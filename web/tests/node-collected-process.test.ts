import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";

// A parent can collect a child as soon as its outcome is settled, while the child's worker still runs.
for (const [hold, when] of [["exit", "between settling its exit and reporting it"], ["start", "before its worker starts"]] as const) {
  test(`a process collected ${when} ends without output`, () => {
    const host = spawnSync("node", ["--no-warnings", new URL("./fixtures/node-collected-process.ts", import.meta.url).pathname, hold], {
      encoding: "utf8", timeout: 20000,
    });
    expect(host.error).toBeUndefined();
    expect(host.stderr).toBe("");
    expect(host.status).toBe(0);
    expect(JSON.parse(host.stdout)).toEqual({ collected: { kind: "exited", code: 0, status: 0 }, code: 0 });
  }, 30000);
}
