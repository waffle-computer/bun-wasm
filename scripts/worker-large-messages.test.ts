import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { errors, received, tick, until, workerPair } from "./fixtures/shared-objects/programs";

// A message to another program is a line of text in a pipe. It can be long, and one that is too long throws at the post.

// The limit only catches a hang.
setDefaultTimeout(120_000);
const cleanup = new Set<() => void>();
afterEach(() => { for (const close of Array.from(cleanup).toReversed()) close(); cleanup.clear(); });

const MiB = 2 ** 20;
/** The longest text that a message can have, in characters. */
const LONGEST = 160 * MiB;
/** Bytes that differ, also from one piece of the text to the next. */
function bytesOf(length: number) {
  const bytes = new Uint8Array(length);
  for (let at = 0; at < length; at += 4093) bytes[at] = at % 251 + 1;
  bytes[length - 1] = 7;
  return bytes;
}

for (const sender of ["parent", "worker"] as const) test(`more than 64 MiB from the ${sender} arrive whole, and so does the next message`, async () => {
  const { child, toChild, upward, downward, pump } = workerPair(cleanup);
  for (const pipe of [upward, downward]) pipe.limit(() => MiB);
  const [from, to] = sender === "parent" ? [toChild, child.parentPort] : [child.parentPort, toChild];
  const messages = received(to), refused = errors(to), bytes = bytesOf(70 * MiB + 1), text = "é".repeat(65 * MiB);
  const { buffer } = bytes.slice();
  from.postMessage(buffer, [buffer]);
  from.postMessage(text);
  from.postMessage("next");
  await until(() => messages.length === 3, pump);
  expect(Buffer.compare(new Uint8Array(messages[0] as ArrayBuffer), bytes)).toBe(0);
  expect(messages[1] === text).toBe(true);
  expect(messages[2]).toBe("next");
  expect(buffer.byteLength).toBe(0);
  expect(refused).toEqual([]);
});

test("a write never copies more than a piece of a long message, and no piece ends within a character", async () => {
  const { child, toChild, downward, pump } = workerPair(cleanup), messages = received(child.parentPort), sizes: number[] = [];
  downward.limit(() => 64 * 1024);
  downward.watch(bytes => sizes.push(bytes.length));
  // Whatever stands before the text in the line, one of these two has halves of a character at the end of its first piece.
  const texts = ["", "x"].map(first => first + "😀".repeat(MiB));
  for (const text of texts) toChild.postMessage(text);
  await until(() => messages.length === 2, pump);
  expect(messages.map((message, index) => message === texts[index])).toEqual([true, true]);
  expect(Math.max(...sizes)).toBeLessThanOrEqual(MiB);
});

const tooLarge: Record<string, () => { value: unknown; transfer?: ArrayBuffer }> = {
  buffer() { const transfer = new ArrayBuffer(LONGEST / 4 * 3 + 3); return { value: transfer, transfer }; },
  "pair of buffers"() { const transfer = new ArrayBuffer(LONGEST / 8 * 3); return { value: [transfer, new ArrayBuffer(LONGEST / 8 * 3)], transfer }; },
  view: () => ({ value: Buffer.alloc(LONGEST / 4 * 3 + 3) }),
  string: () => ({ value: "x".repeat(LONGEST) }),
  // Nobody knows this before the text is there.
  "string with quotes": () => ({ value: "\"".repeat(LONGEST / 2) }),
};
for (const [name, make] of Object.entries(tooLarge)) test(`a ${name} beyond the limit throws at the post, and the connection goes on`, async () => {
  const { parent, child, toChild, pump } = workerPair(cleanup), messages = received(child.parentPort), refused = errors(child.parentPort);
  const { port1, port2 } = new parent.MessageChannel(), { value, transfer } = make(), length = transfer?.byteLength;
  let error: unknown;
  try { toChild.postMessage({ value, port: port2 }, transfer ? [transfer, port2] : [port2]); }
  catch (thrown) { error = thrown; }
  expect(error).toBeInstanceOf(DOMException);
  expect(error).toMatchObject({ name: "DataCloneError", message: "The message is too large: as text it has more than 167772160 characters" });
  expect(transfer?.byteLength).toBe(length);
  port2.postMessage("still here");
  expect(parent.receiveMessageOnPort(port1)).toEqual({ message: "still here" });
  toChild.postMessage("next");
  await until(() => messages.length === 1, pump);
  await tick();
  expect(messages).toEqual(["next"]);
  expect(refused).toEqual([]);
});

test("a message within the program has no such limit", async () => {
  const { parent } = workerPair(cleanup), { port1, port2 } = new parent.MessageChannel(), text = "x".repeat(LONGEST);
  port1.postMessage(text);
  expect((parent.receiveMessageOnPort(port2) as { message: unknown }).message === text).toBe(true);
});

test("a broadcast that is too large reaches nobody", async () => {
  const { parent } = workerPair(cleanup), sender = new parent.BroadcastChannel("large"), peer = new parent.BroadcastChannel("large"), heard: unknown[] = [];
  peer.onmessage = event => heard.push(event.data);
  expect(() => sender.postMessage("x".repeat(LONGEST))).toThrow("too large");
  sender.postMessage("next");
  await until(() => heard.length > 0, () => {});
  expect(heard).toEqual(["next"]);
  sender.close(); peer.close();
});

test("an error that is too large for a message still says that there was one", () => {
  const { child } = workerPair(cleanup), { graph, code } = child.internal.workerErrorData!(new Error("x".repeat(LONGEST)));
  expect(code).toBe("ERR_WORKER_UNSERIALIZABLE_ERROR");
  expect(child.codec.decode(graph)).toMatchObject({ message: "Cannot serialize worker error" });
});
