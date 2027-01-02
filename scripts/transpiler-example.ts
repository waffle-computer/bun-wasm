// The example links Waffle's libc, so even reading its input needs the kernel.
import { createRuntime } from "@waffle-os/runtime";
import { installPrograms } from "@waffle-os/runtime/programs";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const [example, scratch] = process.argv.slice(2);
assert(example && scratch, "Usage: transpiler-example.ts EXAMPLE.wasm SCRATCH");
const program = "/transpile";
const runtime = createRuntime();

async function transpile(...args: string[]) {
  const { exit, stdout, stderr } = await runtime.run(program, args);
  assert.equal(exit?.status, 0, new TextDecoder().decode(stderr.bytes));
  assert.ok(!stdout.truncated, "Incomplete transpiler output");
  return stdout.bytes;
}

try {
  await runtime.programs.ready;
  await installPrograms(runtime, [{ name: "transpiler", programs: [{ path: program, source: () => readFile(example) }] }]);
  const input = "/input.ts";
  await runtime.filesystem.writeFile(input, "const answer: number = 42;\nconsole.log(answer);\n");
  await writeFile(join(scratch, "output.js"), await transpile(input));
  const map = JSON.parse(new TextDecoder().decode(await transpile("--map", input)));
  assert.equal(map.version, 3);
  assert.ok(map.mappings.length > 0);
  assert.ok(map.sourcesContent[0].includes(": number"));

  const hooks = "/input.mjs";
  await runtime.filesystem.writeFile(hooks, await readFile("tests/transpiler-hooks/input.mjs"));
  await writeFile(join(scratch, "hooks.mjs"), await transpile("--await-hooks", hooks));
} finally {
  await runtime.dispose();
}
