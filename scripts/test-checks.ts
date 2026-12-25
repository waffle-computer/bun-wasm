import { spawn, spawnSync } from "node:child_process";
import { constants } from "node:os";
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

const owners = ["runtime", "web", "quality", "package-extra", "cmake", "web-browser", "native-probe"] as const;
type Owner = typeof owners[number];
const batchOwners = new Set<Owner>(["web", "web-browser", "native-probe", "runtime"]);
/** `waiting` says why no job runs a check for now. It stays registered, and a run of its owner counts and names it. */
type Check = { path: string; localRuntime: boolean; batch: string; isolation?: "process"; waiting?: string } & (
  | { owner: "native-probe" | "runtime"; inputs: string[] }
  | { owner: Exclude<Owner, "native-probe" | "runtime">; inputs?: never }
);
const root = resolve(import.meta.dir, "..");
const fields = new Set(["owner", "path", "localRuntime", "batch", "inputs", "isolation", "waiting"]);

function parseOwner(value: unknown): Owner {
  for (const owner of owners) if (value === owner) return owner;
  throw new Error(`Unknown check owner: ${String(value)}`);
}

function inputFiles(inputs: unknown, file: string): string[] {
  if (!Array.isArray(inputs) || inputs.length === 0 || !inputs.every(input => typeof input === "string" && /^[a-zA-Z0-9_.+-]+(?:\/[a-zA-Z0-9_.+-]+)*$/.test(input) && !input.split("/").includes(".."))) throw new Error(`Invalid check input files: ${file}`);
  if (new Set(inputs).size !== inputs.length) throw new Error(`Duplicate check inputs: ${file}`);
  return inputs;
}

function runtimeIsolation(value: object, owner: Owner, file: string): Pick<Check, "isolation"> {
  if (!("isolation" in value)) return {};
  if (owner !== "runtime" || value.isolation !== "process") throw new Error(`Invalid runtime isolation: ${file}`);
  return { isolation: "process" };
}

function waitingReason(value: object, file: string): Pick<Check, "waiting"> {
  if (!("waiting" in value)) return {};
  if (typeof value.waiting !== "string" || value.waiting.trim() === "") throw new Error(`A waiting check says why: ${file}`);
  return { waiting: value.waiting };
}

function checkPath(value: unknown, file: string): string {
  if (typeof value !== "string" || !/^scripts\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.test\.ts$/.test(value)) throw new Error(`Unsafe check path: ${file}`);
  return value;
}

function runsLocally(value: object, owner: Owner, file: string): boolean {
  const localRuntime = "localRuntime" in value ? value.localRuntime : false;
  if (typeof localRuntime !== "boolean" || (localRuntime && owner !== "runtime" && owner !== "web")) throw new Error(`Invalid local runtime selection: ${file}`);
  return localRuntime;
}

function batchName(value: object, owner: Owner, file: string): string {
  const batch = "batch" in value ? value.batch : "default";
  if (batch === "default") return batch;
  if (typeof batch !== "string" || !batchOwners.has(owner) || !/^[0-9]{2}-[a-z0-9-]+$/.test(batch)) throw new Error(`Invalid check batch: ${file}`);
  return batch;
}

export function parseCheck(value: unknown, file: string): Check {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid check: ${file}`);
  if (!("owner" in value) || !("path" in value)) throw new Error(`Missing check fields: ${file}`);
  if (Object.keys(value).some(key => !fields.has(key))) throw new Error(`Unknown check fields: ${file}`);
  const owner = parseOwner(value.owner);
  if (!file.startsWith(`${owner}-`)) throw new Error(`Owner must match manifest prefix: ${file}`);
  const check = {
    path: checkPath(value.path, file),
    localRuntime: runsLocally(value, owner, file),
    batch: batchName(value, owner, file),
    ...runtimeIsolation(value, owner, file),
    ...waitingReason(value, file),
  };
  if (owner === "runtime") return { ...check, owner, inputs: "inputs" in value ? inputFiles(value.inputs, file) : [] };
  if (owner === "native-probe") return { ...check, owner, inputs: inputFiles("inputs" in value ? value.inputs : undefined, file) };
  if ("inputs" in value) throw new Error(`Only runtime and native-probe checks declare input files: ${file}`);
  return { ...check, owner };
}

export function discoverChecks(directory = root): Check[] {
  const manifests = join(directory, "checks");
  const files = readdirSync(manifests).toSorted();
  if (files.length === 0) throw new Error("Missing check manifests");
  const checks = files.map(file => {
    if (!/^[a-z0-9-]+\.json$/.test(file) || !lstatSync(join(manifests, file)).isFile()) throw new Error(`Unsafe manifest: ${file}`);
    const check = parseCheck(JSON.parse(readFileSync(join(manifests, file), "utf8")), file);
    const absolute = join(directory, check.path);
    if (realpathSync(absolute) !== join(realpathSync(directory), check.path)) throw new Error(`Unsafe linked check: ${check.path}`);
    if (!lstatSync(absolute).isFile()) throw new Error(`Missing check input: ${check.path}`);
    return check;
  });
  const paths = new Set<string>();
  for (const { path } of checks) {
    if (paths.has(path)) throw new Error(`Duplicate check owner: ${path}`);
    paths.add(path);
  }
  return checks.toSorted((left, right) => compare(left.path, right.path));
}

function compare(left: string, right: string): number {
  return left < right ? -1 : Number(left > right);
}

export function waitingChecks(owner: string, checks: readonly Check[] = discoverChecks()): { path: string; reason: string }[] {
  return checks.flatMap(({ owner: own, path, waiting }) => own === owner && waiting !== undefined ? [{ path, reason: waiting }] : []);
}

function reportWaiting(owner: string): void {
  const waiting = waitingChecks(owner);
  if (waiting.length === 0) return;
  console.log(`${waiting.length} checks of ${owner} wait and don't run:`);
  for (const { path, reason } of waiting) console.log(`  ${path}: ${reason}`);
}

export function selectChecks(owner: string, checks: readonly Check[] = discoverChecks()): string[] {
  const running = checks.filter(check => check.waiting === undefined);
  if (owner === "local-runtime") return running.filter(check => check.localRuntime).map(check => check.path);
  const selected = parseOwner(owner);
  const paths = running.filter(check => check.owner === selected).map(check => check.path);
  if (paths.length === 0) throw new Error(`Missing checks for ${owner}`);
  return paths;
}

export function namedCheckBatches(owner: string, checks: readonly Check[] = discoverChecks()): { name: string; paths: string[] }[] {
  const paths = new Set(selectChecks(owner, checks));
  if (owner === "local-runtime") return [{ name: "default", paths: Array.from(paths) }];
  const batches = new Map<string, string[]>();
  for (const { path, batch } of checks.filter(check => paths.has(check.path))) batches.set(batch, (batches.get(batch) ?? []).concat([path]));
  return Array.from(batches.keys()).toSorted().map(name => ({ name, paths: batches.get(name)! }));
}

export function checkBatches(owner: string, checks: readonly Check[] = discoverChecks()): string[][] {
  return namedCheckBatches(owner, checks).map(batch => batch.paths);
}

export function selectCheckBatch(owner: string, name: string, checks: readonly Check[] = discoverChecks()): string[] {
  const batch = namedCheckBatches(owner, checks).find(batch => batch.name === name);
  if (!batch) throw new Error(`Unknown check batch for ${owner}: ${name}`);
  return batch.paths;
}

export function automaticChecks(directory = root): { owner: string; path: string }[] {
  return ["tests/package", "web/tests"].flatMap(folder => readdirSync(join(directory, folder)).toSorted()
    .filter(file => folder === "tests/package" ? file.endsWith(".test.ts") : /\.test\.(?:js|ts)$/.test(file))
    .map(file => ({ owner: folder === "tests/package" ? "package" : "web", path: `${folder}/${file}` })));
}

export const checkCommand = (paths: readonly string[]): string[] => ["bun", "test"].concat(paths.map(path => join(root, path)));

export function runCheck(command: readonly string[], env = process.env): number {
  const [executable, ...args] = command;
  if (!executable) throw new Error("Missing check command");
  const child = spawnSync(executable, args, { stdio: "inherit", env });
  if (child.error) throw child.error;
  if (child.signal) throw new Error(`Check runner terminated by ${child.signal}`);
  return child.status ?? 1;
}

function bufferedClose(chunks: Buffer[], status: number | null, signal: NodeJS.Signals | null): { status: number; output: Buffer } {
  const output = signal ? Buffer.concat(chunks.concat([Buffer.from(`\n[check runner terminated by ${signal}]\n`)])) : Buffer.concat(chunks);
  return { status: signal ? 128 + (constants.signals[signal] ?? 1) : (status ?? 1), output };
}

function runBuffered(command: readonly string[], env: NodeJS.ProcessEnv): Promise<{ status: number; output: Buffer }> {
  const [executable, ...args] = command;
  if (!executable) throw new Error("Missing check command");
  return new Promise((resolvePromise, reject) => {
    const child = spawn(executable, args, { stdio: ["ignore", "pipe", "pipe"], env });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", reject);
    child.on("close", (status, signal) => resolvePromise(bufferedClose(chunks, status, signal)));
  });
}

export function testJobs(value: string | undefined): number {
  if (value === undefined) return 1;
  const jobs = Number(value);
  if (!Number.isInteger(jobs) || jobs < 1 || jobs > 4) throw new Error(`Invalid BUN_WASM_TEST_JOBS: ${value}`);
  return jobs;
}

const heavyTestFiles = [
  "scripts/ci-changes.test.ts",
  "scripts/quality-probes.test.ts",
  "scripts/runtime-js-controls.test.ts",
  "scripts/spidermonkey-filenames.test.ts",
  "scripts/update-waffle-records.test.ts",
  "scripts/runtime-types.test.ts",
];

export function shardTestFiles(paths: readonly string[], jobs: number): string[][] {
  if (jobs <= 1 || paths.length <= 1) return [paths.slice()];
  const heavyRank = new Map(heavyTestFiles.map((path, index) => [path, index]));
  const keyOf = (path: string) => isAbsolute(path) ? relative(root, path) : path;
  const heavy = paths
    .filter(path => heavyRank.has(keyOf(path)))
    .toSorted((a, b) => heavyRank.get(keyOf(a))! - heavyRank.get(keyOf(b))!);
  const rest = paths.filter(path => !heavyRank.has(keyOf(path)));
  const ordered = heavy.concat(rest);
  const count = Math.min(jobs, ordered.length);
  const shards = Array.from({ length: count }, (): string[] => []);
  for (const [index, path] of ordered.entries()) shards[index % count]!.push(path);
  return shards;
}

// Bun's 5 second default is a speed judgment on a busy machine. This only catches a hang.
const hangCap = ["--timeout", "60000"];

export async function runShardedFiles(files: readonly string[], jobs: number, env = process.env): Promise<number> {
  if (jobs <= 1 || files.length <= 1) return runCheck(["bun", "test"].concat(hangCap, files), env);
  const shards = shardTestFiles(files, jobs);
  const results = await Promise.all(shards.map(shard => runBuffered(["bun", "test"].concat(hangCap, shard), env)));
  for (const result of results) process.stdout.write(result.output);
  return results.find(result => result.status !== 0)?.status ?? 0;
}

async function runBatch(owner: string, paths: readonly string[]): Promise<number> {
  if (owner === "runtime" && process.env.BUN_WASM_RUNTIME_JOBS !== undefined) {
    const { runtimeJobs, runRuntimeChecks } = await import("./runtime-file-checks.ts");
    const jobs = runtimeJobs(process.env.BUN_WASM_RUNTIME_JOBS);
    if (jobs > 1) return runRuntimeChecks(paths, process.env, jobs);
  }
  const jobs = owner === "quality" || owner === "web" ? testJobs(process.env.BUN_WASM_TEST_JOBS) : 1;
  if (jobs > 1) return runShardedFiles(paths.map(path => join(root, path)), jobs, process.env);
  return runCheck(checkCommand(paths), process.env);
}

async function runOwner(owner: string, batch?: string): Promise<number> {
  reportWaiting(owner);
  const batches = batch === undefined ? checkBatches(owner) : [selectCheckBatch(owner, batch)];
  for (const paths of batches) {
    const status = await runBatch(owner, paths);
    if (status !== 0) return status;
  }
  return 0;
}

export function checkArguments(args: readonly string[]) {
  const [owner, ...options] = args;
  if (!owner) throw new Error("Missing check owner");
  const at = options.indexOf("--batch");
  const batch = at < 0 ? undefined : options[at + 1];
  if (at >= 0 && (!batch || batch.startsWith("--"))) throw new Error("Missing check batch");
  const rest = at < 0 ? options : options.toSpliced(at, 2);
  if (rest.length > 1 || (rest.length === 1 && rest[0] !== "--list" && rest[0] !== "--batches")) throw new Error("Unexpected check arguments");
  if (batch !== undefined && rest[0] === "--batches") throw new Error("Cannot list batches while selecting one");
  return { owner, batch, list: rest[0] === "--list", batches: rest[0] === "--batches" };
}

if (import.meta.main) {
  const { owner, batch, list, batches } = checkArguments(process.argv.slice(2));
  if (owner === "waiting") for (const each of owners) reportWaiting(each);
  else if (batches) console.log(JSON.stringify(namedCheckBatches(owner).map(({ name }) => name)));
  else if (list) console.log((batch === undefined ? selectChecks(owner) : selectCheckBatch(owner, batch)).join("\n"));
  else process.exitCode = await runOwner(owner, batch);
}
