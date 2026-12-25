import { createHash } from "node:crypto";
import type { PreparedReceipt } from "../../src/program-files.ts";

/** What the build would write about a program with these bytes. */
export function preparedFixture(program: Uint8Array): PreparedReceipt {
  const output = { bytes: program.length, sha256: createHash("sha256").update(program).digest("hex") };
  return { revision: 8, source: output, output, profile: "ordinary", fork: null, functions: [] };
}
