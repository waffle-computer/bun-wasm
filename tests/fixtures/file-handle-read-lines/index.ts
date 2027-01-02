import { once } from "node:events";
import { createReadStream } from "node:fs";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface, Interface } from "node:readline";

const folder = await mkdtemp(join(tmpdir(), "read-lines-"));
const path = join(folder, "lines.txt");
await writeFile(path, "one\r\ntwo\n\n日本\rlast");

const whole = await open(path);
const reader = whole.readLines();
console.log(reader instanceof Interface);
for await (const line of reader) console.log(JSON.stringify(line));

const part = await open(path);
for await (const line of part.readLines({ start: 5, end: 7 })) console.log("part", JSON.stringify(line));
// Who has read the last line can still wait for the end of the stream.
for (const text of ["", "\n", "one", "one\ntwo\n"]) {
  await writeFile(path, text);
  const input = createReadStream(path);
  const lines: string[] = [];
  for await (const line of createInterface({ input })) lines.push(line);
  const wasClosed = input.closed;
  if (!wasClosed) await once(input, "close");
  console.log("closed", wasClosed, JSON.stringify(lines));
}
await rm(folder, { recursive: true });
