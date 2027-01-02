/** Runs fixtures as an app runs Bun: a runtime, `installBun()`, and commands. Each fixture gets a system of its own. */
import { createRuntime, type Runtime } from "@waffle-os/runtime";
import { type BunProgram, installBun } from "../../src/install-bun.js";
import { checkInstallation, INSTALL_CASE } from "./install-bun.js";
import { ADAPTER_PATH } from "../../scripts/runner-policy.js";
import { bytesOf, type FixtureOutcome, type FixturePlan, Program, Served, textOf } from "./plan.js";

const OUTPUT_BYTES = 32 * 1024 * 1024;
/** Everybody may make files in `/`, as fixtures do. */
const OPEN_FOLDER = 0o777;
const SERVERS = "/srv/tests";
const TAR = "/usr/bin/tar";
const BASE_ENV = { PATH: "/usr/bin:/bin", HOME: "/", PWD: "/", BUNWASM_TEST: "1", BUNWASM_TEST_HOST: "browser" };

const bytesAt = async (path: string): Promise<Uint8Array> => {
  const answer = await fetch(path);
  if (!answer.ok) throw new Error(`${path}: ${answer.status}`);
  return new Uint8Array(await answer.arrayBuffer());
};
/** A page asks for a program once, however many fixtures run in it. */
const loaded = new Map<string, Promise<Uint8Array>>();
const bytesOnce = (path: string) => (): Promise<Uint8Array> => {
  const bytes = loaded.get(path) ?? bytesAt(path);
  loaded.set(path, bytes);
  return bytes;
};
async function program(path: string): Promise<BunProgram> {
  const prepared = JSON.parse(textOf(await bytesOnce(`${path}.prepared.json`)())) as BunProgram["prepared"];
  return { source: bytesOnce(`${path}.wasm`), prepared };
}
/** A build may have left it out. */
const tools = (): Promise<BunProgram | undefined> => program(Served.Tools).catch(() => undefined);

/** As the user of the programs, so that they can change the files. */
async function unpack(runtime: Runtime, archive: string, folder: string): Promise<void> {
  const { exit, stderr } = await runtime.run(TAR, ["-xf", "-", "-C", folder], { stdin: await bytesAt(archive), cwd: "/" });
  if (exit?.status !== 0) throw new Error(`cannot unpack ${archive}: ${textOf(stderr.bytes)}`);
}

async function openFolder(runtime: Runtime, path: string): Promise<void> {
  await runtime.filesystem.mkdirp(path);
  await runtime.filesystem.chmod(path, OPEN_FOLDER);
}

/** Answers its address once it listens. */
async function startServer(runtime: Runtime): Promise<string> {
  await openFolder(runtime, SERVERS);
  await unpack(runtime, Served.Servers, SERVERS);
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  let printed = "";
  const command = runtime.spawn(Program.Bun, ["run", `${SERVERS}/http.ts`], {
    cwd: SERVERS,
    env: { ...BASE_ENV, HOME: SERVERS, PWD: SERVERS },
    stdout: {
      onChunk(bytes) {
        printed += textOf(bytes);
        const port = /^(\d+)\n/.exec(printed)?.[1];
        if (port) resolve(`http://127.0.0.1:${port}`);
      },
    },
  });
  void command.result.then(({ stderr }) => reject(new Error(`the test server has ended: ${textOf(stderr.bytes)}`)), reject);
  return promise;
}

async function shown(runtime: Runtime, folder: string, path: string): Promise<string> {
  const bytes = await runtime.filesystem.readFile(`${folder}/${path}`.replace("//", "/")).catch(() => undefined);
  return `--- ${path}\n${bytes ? textOf(bytes) : "(missing)\n"}`;
}

async function runIn(runtime: Runtime, plan: FixturePlan): Promise<Omit<FixtureOutcome, "errors">> {
  await runtime.filesystem.ready();
  await runtime.filesystem.chmod("/", OPEN_FOLDER);
  const options = {
    adapter: new URL(ADAPTER_PATH, location.href),
    programs: { bun: await program(Served.Bun), packageManager: await program(Served.PackageManager), tools: await tools() },
  };
  if (plan.name === INSTALL_CASE) await checkInstallation(runtime, options);
  else await installBun(runtime, options);
  const { folder } = plan;
  if (folder !== "/") await openFolder(runtime, folder);
  await unpack(runtime, `${Served.Fixtures}${plan.name}.tar`, folder);
  const env = { ...BASE_ENV, HOME: folder, PWD: folder, TEST_SITE: location.origin, TEST_SERVER: plan.needsServer ? await startServer(runtime) : "", ...plan.env };
  const output = { limitBytes: OUTPUT_BYTES };
  const start = performance.now();
  const { exit, stopRequested, stdout, stderr } = await runtime.run(plan.program, plan.command, {
    cwd: folder,
    env,
    stdin: bytesOf(plan.input),
    stdout: output,
    stderr: output,
    deadlineMs: plan.limitMs,
    onLeaderExit: "stop",
  });
  const ms = performance.now() - start;
  let text = textOf(stdout.bytes);
  for (const path of plan.show) text += await shown(runtime, folder, path);
  const isLate = stopRequested === "deadline";
  return { status: isLate ? "still ran at the limit" : exit?.status ?? `not started: ${JSON.stringify(exit)}`, stdout: text, stderr: textOf(stderr.bytes), ms };
}

const tests = {
  async run(plan: FixturePlan): Promise<FixtureOutcome> {
    const errors: string[] = [];
    const runtime = createRuntime({ files: "/", onError: error => void errors.push(String(error)) });
    try {
      return { ...await runIn(runtime, plan), errors };
    } catch (error) {
      return { status: String(error), stdout: "", stderr: "", ms: 0, errors };
    } finally {
      await runtime.dispose();
    }
  },
};
export type FixturePage = typeof tests;
Object.assign(globalThis, { fixtures: tests });
