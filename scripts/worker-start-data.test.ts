import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { received, until, workerPair } from "./fixtures/shared-objects/programs";
import { sourceChannel, sourcePorts } from "./fixtures/shared-objects/source-runtime";

// `workerData` and the environment data are the first line in the pipe to a worker, which it reads before its script runs.

// The limit only catches a hang.
setDefaultTimeout(120_000);
const cleanup = new Set<() => void>();
afterEach(() => { for (const close of Array.from(cleanup).toReversed()) close(); cleanup.clear(); });

const MiB = 2 ** 20;
/** More than the longest text of a message has room for. */
const TOO_LARGE = 121 * MiB;

test("more than 64 MiB are there when the script begins, though the pipe takes little of it at once", () => {
  const bytes = new Uint8Array(70 * MiB + 1).fill(7), text = "é😀".repeat(MiB);
  const { child } = workerPair(cleanup, { bytes, text }, { room: 64 * 1024 });
  const data = child.workerData as unknown as { bytes: Uint8Array; text: string };
  expect(Buffer.compare(data.bytes, bytes)).toBe(0);
  expect(data.text === text).toBe(true);
});

test("what was sent behind the data waits in the pipe until the script has begun", async () => {
  let sender: { postMessage(value: unknown): void; close(): void } | undefined;
  const { child, pump } = workerPair(cleanup, "data", { beforeStart(parent, toChild) {
    toChild.postMessage("message");
    sender = new parent.BroadcastChannel("early");
    sender.postMessage("broadcast");
  } });
  const channel = new child.BroadcastChannel("early"), heard: unknown[] = [];
  cleanup.add(() => { sender?.close(); channel.close(); });
  channel.onmessage = event => heard.push(event.data);
  const messages = received(child.parentPort);
  await until(() => messages.length + heard.length === 2, pump);
  expect([child.workerData as unknown, messages, heard]).toEqual(["data", ["message"], ["broadcast"]]);
});

test("data that is too large throws before a process is started, and everything stays with the program", async () => {
  const { parent } = workerPair(cleanup), { port1, port2 } = new parent.MessageChannel(), { buffer } = new Uint8Array(TOO_LARGE);
  const ports = parent.__fixturePorts().length;
  // This runtime has no `spawn`, so an attempt to start one would throw something else.
  expect(() => new parent.Worker("", { eval: true, workerData: { buffer, port2 }, transferList: [buffer, port2] })).toThrow("The message is too large");
  expect(buffer.byteLength).toBe(TOO_LARGE);
  port2.postMessage("still here");
  expect(parent.receiveMessageOnPort(port1)).toEqual({ message: "still here" });
  await until(() => parent.__fixturePorts().length === ports, () => {});
});

test("a worker whose program ends before it has sent all of the data doesn't run", () => {
  const begun = [new TextEncoder().encode('{"kind":"start","body":{"gra')];
  for (const chunks of [[], begun]) {
    const child = sourcePorts({ channel: sourceChannel({ procRead: () => chunks.shift() ?? 0, procClose: () => 0 }) });
    expect(() => child.initialize()).toThrow(/ended before|Incomplete/);
    expect(child.parentPort).toBeNull();
  }
});
