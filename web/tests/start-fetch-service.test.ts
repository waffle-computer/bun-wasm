import { expect, test } from "bun:test";
import { startFetchService } from "../src/net/start-fetch-service.js";
import { fakeLocalListener, type FakeProgram } from "./local-listener-fake.js";

/** A service whose page has asked a server that never answers. */
async function askForever() {
  const listener = fakeLocalListener();
  const programs: FakeProgram[] = [];
  const steps: string[] = [];
  const asked = Promise.withResolvers<AbortSignal>();
  const fetch = (_url: string, { signal }: RequestInit) => {
    asked.resolve(signal!);
    return new Promise<Response>((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason)));
  };
  const remove = await startFetchService({
    filesystem: {
      mkdirp: async path => { steps.push(`folder ${path}`); },
      remove: async path => { steps.push(`remove ${path}`); },
      directoryHandle: async () => ({ handle: 1, release: () => steps.push("release") }),
    },
    network: async () => ({
      listenLocal: async ({ name }) => {
        steps.push(`listen ${name}`);
        // As the kernel's listener does, this one ends its connections with itself.
        return { port: listener.port, close: async () => { for (const program of programs) program.close(); } };
      },
    }),
  }, { fetch });
  const program = listener.connect();
  programs.push(program);
  program.send("GET https://example.test/slow HTTP/1.1\r\n\r\n");
  return { remove, program, steps, signal: await asked.promise, dispose: listener.dispose };
}

const aborted = (signal: AbortSignal): Promise<void> => new Promise(resolve => {
  if (signal.aborted) resolve();
  signal.addEventListener("abort", () => resolve());
});

test("the socket is new, and the folder is given back", async () => {
  const { steps, remove, dispose } = await askForever();
  expect(steps).toEqual(["folder /run/bun", "remove /run/bun/fetch.sock", "listen fetch.sock", "release"]);
  await remove();
  dispose();
});

test("the end of the service ends the page's requests under way", async () => {
  const { signal, remove, dispose } = await askForever();
  expect(signal.aborted).toBe(false);
  await remove();
  await aborted(signal);
  dispose();
});

test("so does the end of the program", async () => {
  const { signal, program, remove, dispose } = await askForever();
  program.close();
  await aborted(signal);
  await remove();
  dispose();
});
