import { expect, test } from "bun:test";
import { memoryViews } from "../src/memory-views.ts";

const PAGE = 65536;

test("views stay the same until the memory grows, and then cover all of it", () => {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 4 });
  const views = memoryViews(memory);
  const [bytes, view] = [views.bytes(), views.view()];
  bytes[42] = 123;
  expect(views.bytes()).toBe(bytes);
  expect(views.view()).toBe(view);

  memory.grow(1);
  // Either of them may be the first that somebody asks for.
  expect(views.view().byteLength).toBe(2 * PAGE);
  expect(views.bytes().length).toBe(2 * PAGE);
  expect(views.view().getUint8(42)).toBe(123);
  views.view().setUint32(PAGE + 8, 0x12345678, true);
  expect(Array.from(views.bytes().subarray(PAGE + 8, PAGE + 12))).toEqual([0x78, 0x56, 0x34, 0x12]);

  memory.grow(0);
  expect(views.bytes()[PAGE + 8]).toBe(0x78);
});
