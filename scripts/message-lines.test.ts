import { expect, test } from "bun:test";
import { messageLines } from "./spawn-runtime-proc-fixture";

function read(pieces: Iterable<Uint8Array>) {
  const lines = messageLines.open();
  const got: string[] = [];
  for (const piece of pieces) {
    lines.add(piece);
    for (let line = lines.next(); line !== null; line = lines.next()) got.push(line);
  }
  return { got, waiting: lines.waiting };
}

const text = '{"a":"é"}\n\n["日本",1]\n{"unfinished';
const bytes = new TextEncoder().encode(text);
const wanted = ['{"a":"é"}', "", '["日本",1]'];

test("lines arrive whole, in whichever pieces their bytes come", () => {
  for (const size of [1, 2, 3, 7, bytes.length]) {
    const pieces = Array.from({ length: Math.ceil(bytes.length / size) }, (_, index) => bytes.subarray(index * size, (index + 1) * size));
    expect(read(pieces)).toEqual({ got: wanted, waiting: '{"unfinished'.length });
  }
});

test("lines that were not asked for yet count as waiting, and clear forgets all", () => {
  const lines = messageLines.open();
  lines.add(new TextEncoder().encode("one\ntwo\nthr"));
  expect(lines.next()).toBe("one");
  expect(lines.waiting).toBe("two\nthr".length);
  lines.clear();
  expect(lines.waiting).toBe(0);
  expect(lines.next()).toBeNull();
});
