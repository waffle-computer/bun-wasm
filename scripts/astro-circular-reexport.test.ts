import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { cases } from "../tests/fixtures/astro-circular-reexport/graphs";
import { stableScratch } from "./stable-scratch";

const scratch = stableScratch("astro-reexport");
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

for (const { file, graph, valid } of cases(scratch)) {
  for (const command of ["node", "bun"]) {
    test(`${command} runs ${file.slice(scratch.length)}`, () => {
      const result = spawnSync(command, [file], { encoding: "utf8", timeout: 30_000 });
      expect(result.error).toBeUndefined();
      expect(result.signal).toBeNull();
      if (valid) return expect(result.status, result.stderr).toBe(0);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(graph === "tdz" ? /ReferenceError/ : /Fragment/);
    }, 60_000);
  }
}
