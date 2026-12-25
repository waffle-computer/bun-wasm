/** Runs Bun on the project of a test. Both are programs of one system, so the test sees each file as it is written. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";

export interface Command {
  readonly expected?: number;
  /** Beside the test's own variables. */
  readonly env?: Readonly<Record<string, string>>;
}
export interface Outcome {
  /** Nothing when a signal has ended it. */
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** Both, in the order in which they came. */
  readonly output: string;
}

export function startBun(directory: string, args: readonly string[], env: Command["env"] = {}) {
  return spawn(process.execPath, args, {
    cwd: directory,
    env: { ...process.env, HOME: directory, PWD: directory, BUN_INSTALL_CACHE_DIR: join(directory, "cache"), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export async function outcomeOf(directory: string, args: readonly string[], env?: Command["env"]): Promise<Outcome> {
  const child = startBun(directory, args, env);
  let output = "";
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", bytes => { output += bytes; stdout += bytes; });
  child.stderr.on("data", bytes => { output += bytes; stderr += bytes; });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  return { code, output, stdout, stderr };
}

/** Fails when Bun ends with another status than the expected one. */
export async function runBun(directory: string, args: readonly string[], { expected = 0, env }: Command = {}): Promise<Outcome> {
  const outcome = await outcomeOf(directory, args, env);
  assert.equal(outcome.code, expected, `bun ${args.join(" ")}\n${outcome.output}`);
  return outcome;
}

/** `bun install` with the packages of `registry`. Answers what it printed. */
export async function install(directory: string, registry: string, args: readonly string[] = [], { env, expected }: Command = {}): Promise<string> {
  return (await runBun(directory, ["install"].concat(args), { expected, env: { NPM_CONFIG_REGISTRY: registry, ...env } })).output;
}
