// Runs every row, or those named as arguments, in a fresh process of its own and compares the frames that its
// callbacks saw with rows.ts. The bytes for a row's stdin wait for the row's markers.
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isRowId, type Observation, type Order, Printed, type Report, rowIds, rows, type RowId, STDIN_MARKERS, type StdinGate } from "./rows.ts";

const ROW_TIMEOUT_MS = 30_000;
const directory = dirname(fileURLToPath(import.meta.url));
const rowScript = join(directory, "row.ts");
type Child = Bun.Subprocess<"pipe", "pipe", "pipe">;

const markerSeen = (output: string, index: number): boolean => output.split("\n").includes(STDIN_MARKERS[index] ?? "");

/** A row may have ended before. */
async function closeStdin(child: Child): Promise<void> {
  await Promise.resolve(child.stdin.end()).catch(() => undefined);
}

async function feed(child: Child, gate: StdinGate, output: string, next: number): Promise<number> {
  while (next < gate.inputs.length && markerSeen(output, next)) {
    child.stdin.write(gate.inputs[next]!);
    await child.stdin.flush();
    next++;
    if (next === gate.inputs.length && gate.close === "after-inputs") await closeStdin(child);
  }
  return next;
}

async function readOutput(child: Child, gate: StdinGate | undefined): Promise<string> {
  const decoder = new TextDecoder();
  let output = "";
  let next = 0;
  for await (const chunk of child.stdout) {
    output += decoder.decode(chunk, { stream: true });
    if (gate) next = await feed(child, gate, output, next);
  }
  return output + decoder.decode();
}

const sameRecords = (expected: readonly Observation[], actual: readonly Observation[]): boolean => isDeepStrictEqual(Array.from(expected), actual);

function outOfOrder(order: Order & { kind: "sites" }, actual: readonly Observation[]): string[] {
  const firsts = order.sequence.map(site => actual.findIndex(record => record[0] === site));
  const reasons = firsts.some((index, position) => index < 0 || (position > 0 && index < firsts[position - 1]!))
    ? [`first callbacks not in order ${order.sequence.join(" < ")}`] : [];
  if (!order.drainedBefore) return reasons;
  const [before, after] = order.drainedBefore;
  const drained = actual.findLastIndex(record => record[0] === before) < actual.findIndex(record => record[0] === after);
  return reasons.concat(drained ? [] : [`not every ${before} preceded ${after}`]);
}

function differences(id: RowId, actual: readonly Observation[]): string[] {
  const expect: readonly Observation[] = rows[id].expect;
  const order: Order = rows[id].order;
  if (order.kind === "exact") return sameRecords(expect, actual) ? [] : [`expected ${JSON.stringify(expect)}, saw ${JSON.stringify(actual)}`];
  const sites = new Set(expect.map(record => record[0]));
  const unknown = actual.filter(record => !sites.has(record[0])).map(record => `unexpected callback ${JSON.stringify(record)}`);
  const wrong = Array.from(sites).flatMap(site => {
    const wanted = expect.filter(record => record[0] === site), seen = actual.filter(record => record[0] === site);
    return sameRecords(wanted, seen) ? [] : [`expected ${JSON.stringify(wanted)}, saw ${JSON.stringify(seen)}`];
  });
  return unknown.concat(wrong, outOfOrder(order, actual));
}

function linesAfter(output: string, prefix: string): string[] {
  return output.split("\n").filter(line => line.startsWith(prefix)).map(line => line.slice(prefix.length));
}

function judge(id: RowId, exitCode: number, output: string, stderr: string): string[] {
  const text = linesAfter(output, Printed.Report)[0];
  if (!text) return [`no report, exit code ${exitCode}`, stderr];
  const { settled, armed, error } = JSON.parse(text) as Report;
  if (error !== null || exitCode !== 0) return [`exit code ${exitCode}`, error ?? stderr];
  if ("armed" in rows[id] && !armed) return ["the blocked operation had ended before its checkpoint"];
  const records = linesAfter(output, Printed.Event).map(line => JSON.parse(line) as Observation);
  if (records.length > settled) return [`callbacks after the row's end: ${JSON.stringify(records.slice(settled))}`];
  return differences(id, records);
}

/** A resource that is still referenced keeps the row's process alive. */
async function runRow(id: RowId): Promise<string[]> {
  const gate: StdinGate | undefined = "stdin" in rows[id] ? rows[id].stdin : undefined;
  const child: Child = Bun.spawn([process.execPath, rowScript, id], { cwd: directory, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    child.kill("SIGKILL");
  }, ROW_TIMEOUT_MS);
  if (!gate) await closeStdin(child);
  const [output, stderr] = await Promise.all([readOutput(child, gate), new Response(child.stderr).text()]);
  const exitCode = await child.exited;
  clearTimeout(timer);
  await closeStdin(child);
  return late ? ["has not ended by itself", output, stderr] : judge(id, exitCode, output, stderr);
}

const requested = process.argv.slice(2);
for (const name of requested) if (!isRowId(name)) throw new Error(`unknown row: ${name}`);
for (const id of requested.length ? requested.filter(isRowId) : rowIds) {
  const reasons = await runRow(id);
  console.log([`${id}: ${reasons.length ? "wrong" : "ok"}`].concat(reasons).join("\n  "));
}
