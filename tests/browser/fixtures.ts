/** Reads what `tests/fixtures/<name>` asks for, and compares what a run of it has answered. */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bytesOf, type FixtureOutcome, type FixturePlan, Program } from "./plan.ts";

const ROOT = join(import.meta.dir, "../..");
const FIXTURES = join(ROOT, "tests/fixtures");
/** Which engines a fixture is for. */
const CHECKS = join(ROOT, "checks");
const ENGINE = "browser";
/** Several programs of a system together, in a shell script. */
const CASES = join(import.meta.dir, "cases");
const RULES = join(ROOT, "tests/normalize.sed");
const SCRIPT = "run.sh";
const WANTED = "expected.txt";
const ENTRIES = ["index.js", "index.mjs", "index.cjs", "index.ts", "index.tsx", "index.jsx"];
const LIMIT_MS = 60_000;
const ROOT_FOLDER = "/";
/** `bun test` looks through all folders below its own, and `/proc` below `/` has no end: it links to `/` itself. */
const PROJECT = "/project";
/** These have drivers of their own, for hosts that aren't a page. */
const DRIVEN = new Set(["http-response-lifecycle", "io-resource-context", "worker-review", "fs-empty-read", "stdout-busy-loop", "fs-writev-partial", "pipe-closed-output"]);

export const folderOf = (name: string): string => {
  const path = join(CASES, name);
  return existsSync(path) ? path : join(FIXTURES, name);
};
const read = (name: string, file: string, encoding: BufferEncoding = "utf8"): string | undefined => {
  const path = join(folderOf(name), file);
  return existsSync(path) ? readFileSync(path, encoding) : undefined;
};
const linesOf = (text = ""): string[] => text.replace(/\n$/, "").split("\n").filter((line, _, all) => all.length > 1 || line !== "");

/** Without the folders that other tests use. */
export const allFixtures = (): string[] => readdirSync(CASES).concat(readdirSync(FIXTURES))
  .filter(name => !DRIVEN.has(name) && existsSync(join(folderOf(name), WANTED))).toSorted();
interface Check { readonly path?: string; readonly engines?: readonly string[]; readonly profile?: string }
/** By the folder that each is about. */
let checks: Map<string | undefined, Check> | undefined;
function readChecks(): Map<string | undefined, Check> {
  const files = readdirSync(CHECKS).filter(file => file.endsWith(".json"));
  return new Map(files.map(file => {
    const check = JSON.parse(readFileSync(join(CHECKS, file), "utf8")) as Check;
    return [check.path, check];
  }));
}
const checkOf = (name: string): Check => (checks ??= readChecks()).get(`tests/fixtures/${name}`) ?? {};
/** Why the engine of a browser doesn't run it. */
export function reasonToSkip(name: string): string | undefined {
  const [reason] = linesOf(read(name, "skip-browser"));
  if (reason) return reason;
  const { engines, profile } = checkOf(name);
  if (profile) return `for the profile ${profile}`;
  return engines && !engines.includes(ENGINE) ? `for ${engines.join(", ")}` : undefined;
}
/** Whether the browser has to be started with `gc()`. */
export const needsGc = (name: string): boolean => existsSync(join(folderOf(name), "expose-gc"));

function commandOf(name: string): string[] {
  const given = read(name, "cmd");
  if (given !== undefined) return linesOf(given);
  const entry = ENTRIES.find(file => existsSync(join(folderOf(name), file)));
  if (!entry) throw new Error(`${name} has no index file`);
  return ["run", `/${entry}`];
}

/** Fixtures that name a file by its whole path have to be in `/`. */
const folderFor = (command: readonly string[]): string =>
  command[0] === "test" && !command.some(argument => argument.startsWith("/")) ? PROJECT : ROOT_FOLDER;

export function planOf(name: string): FixturePlan {
  const env = linesOf(read(name, "env")).map((line): [string, string] => {
    const at = line.indexOf("=");
    return [line.slice(0, at), line.slice(at + 1)];
  });
  const isScript = existsSync(join(folderOf(name), SCRIPT));
  const command = isScript ? [`/${SCRIPT}`] : commandOf(name).concat(linesOf(read(name, "args")));
  return {
    name,
    program: isScript ? Program.Shell : Program.Bun,
    command,
    folder: folderFor(command),
    env: Object.fromEntries(env),
    input: read(name, "stdin", "latin1") ?? "",
    show: linesOf(read(name, "show")).filter(Boolean),
    needsServer: existsSync(join(folderOf(name), "host")),
    limitMs: LIMIT_MS,
  };
}

async function printed(command: string[], input?: string): Promise<string> {
  const child = Bun.spawn(command, { stdin: input === undefined ? "ignore" : bytesOf(input), stdout: "pipe", stderr: "inherit" });
  return Buffer.from(await new Response(child.stdout).arrayBuffer()).toString("latin1");
}

async function differenceOf(name: string, file: string, got: string, scratch: string): Promise<string> {
  const wanted = read(name, file, "latin1");
  const normal = await printed(["sed", "-E", "-f", RULES], got.replaceAll(`${PROJECT}/`, ROOT_FOLDER));
  if (wanted === undefined || normal === wanted) return "";
  const path = join(scratch, `${name}.${file}`);
  writeFileSync(path, normal, "latin1");
  return printed(["diff", "-u", "-a", "--label", file, "--label", "got", join(folderOf(name), file), path]);
}

/** Answers what is wrong, or nothing. */
export async function wrongWith(name: string, outcome: FixtureOutcome, scratch: string): Promise<string | undefined> {
  const wanted = Number(read(name, "expected_exit") ?? 0);
  const parts = [
    outcome.status === wanted ? "" : `ended with ${outcome.status}, not ${wanted}\n`,
    await differenceOf(name, WANTED, outcome.stdout, scratch),
    await differenceOf(name, "expected_stderr.txt", outcome.stderr, scratch),
  ].filter(Boolean);
  if (parts.length === 0) return undefined;
  return parts.concat(outcome.stderr && `stderr:\n${outcome.stderr}`, outcome.errors.map(error => `page: ${error}\n`)).join("");
}
