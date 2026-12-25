import { expect, test } from "bun:test";
import { Duplex } from "node:stream";
import type { PreviewHostInput, PreviewHostOpen, PreviewHostOutput } from "waffle/preview";
import { NativeSocketExchange } from "../scripts/preview-exchanges";
import { hostFrame } from "../src/preview-owner-protocol";

const REQUEST: PreviewHostOpen = {
  type: "socket", url: "ws://127.0.0.1:8888/socket", method: "GET", headers: [],
  authorization: { owner: "owner", port: 3137, origin: "http://127.0.0.1:8888", capability: "0123456789abcdef" },
};
/** Of the socket's data, that may wait for the server. */
const MOST_UNANSWERED = 4;

/** An exchange between a socket of the test and an owner that the test plays. */
function exchange(head = "") {
  const sent: string[] = [];
  let answer!: (message: PreviewHostOutput) => void;
  const socket = new Duplex({ read() {}, write(_chunk, _encoding, done) { done(); } });
  const transport = {
    open(_request: PreviewHostOpen, output: (message: PreviewHostOutput) => void) { answer = output; return "exchange"; },
    input(_id: string, message: PreviewHostInput) { sent.push(message.type === "data" ? new TextDecoder().decode(message.chunk) : message.type); },
    retire() {},
    connected: () => true,
  };
  new NativeSocketExchange(socket, Buffer.from(head), transport).start(REQUEST);
  answer({ type: "accepted" });
  /** Hands `text` in as one piece, and lets the stream take its turns. */
  const write = async (text: string) => { socket.push(text); await Bun.sleep(1); };
  const pull = async () => { answer({ type: "pull" }); await Bun.sleep(1); };
  return { sent, socket, write, pull };
}

test("a pull leaves the socket open", async () => {
  const { sent, socket, write, pull } = exchange("head");
  await write("one");
  await pull();
  await pull();
  await write("two");
  expect(sent).toEqual(["head", "one", "two"]);
  expect(socket.destroyed).toBe(false);
});

test("a socket waits when the server doesn't read, and loses nothing", async () => {
  const { sent, socket, write, pull } = exchange();
  const pieces = Array.from({ length: MOST_UNANSWERED + 2 }, (_, i) => `<${i}>`);
  for (const piece of pieces) await write(piece);
  expect(sent).toEqual(pieces.slice(0, MOST_UNANSWERED));
  expect(socket.isPaused()).toBe(true);
  for (const _ of pieces) await pull();
  expect(sent.join("")).toBe(pieces.join(""));
  expect(socket.destroyed).toBe(false);
});

test("a pull that answers nothing ends the socket", async () => {
  const { sent, socket, pull } = exchange();
  await pull();
  expect(socket.destroyed).toBe(true);
  expect(sent).toEqual(["end"]);
});

test("the frames of an owner carry a pull", () => {
  const frame = { type: "output", id: "exchange", output: { type: "pull" } } as const;
  expect(hostFrame(JSON.stringify(frame))).toEqual(frame as ReturnType<typeof hostFrame>);
});
