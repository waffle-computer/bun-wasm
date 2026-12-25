import { expect, test } from "bun:test";
import { createNewsListener } from "../src/news-listener.ts";

function fixture() {
  const word = new Int32Array(new SharedArrayBuffer(4));
  let told = 0;
  let next = Promise.withResolvers<void>();
  const listener = createNewsListener(word, () => { told++; next.resolve(); });
  return {
    word, listener, told: () => told,
    /** Settles with the next call of `onNews`. */
    news() { next = Promise.withResolvers<void>(); return next.promise; },
    /** Moves the word, and wakes nobody unless `wakes`. */
    move(wakes = true) { Atomics.add(word, 0, 1); return wakes ? Atomics.notify(word, 0) : 0; },
  };
}
const later = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

test("a move of the word is told once", async () => {
  const { listener, told, news, move } = fixture();
  const heard = news();
  listener.listen(0);
  expect(told()).toBe(0);
  expect(move()).toBe(1);
  await heard;
  await later(20);
  expect(told()).toBe(1);
});

test("a move between the look and the wait is told at once", () => {
  const { listener, told, move } = fixture();
  move();
  listener.listen(0);
  expect(told()).toBe(1);
});

test("a lost wake-up is found by looking", async () => {
  const { listener, told, news, move } = fixture();
  const heard = news();
  listener.listen(0);
  move(false);
  await heard;
  expect(told()).toBe(1);
});

test("asked again for the same value it keeps its one wait", async () => {
  const { listener, told, news, move } = fixture();
  const heard = news();
  for (let turn = 0; turn < 100; turn++) listener.listen(0);
  expect(move()).toBe(1);
  await heard;
  await later(20);
  expect(told()).toBe(1);
});

test("a wait that a later one replaced tells nothing", async () => {
  const { word, listener, told, news, move } = fixture();
  listener.listen(0);
  // The move is seen by a turn of the loop before its wake-up arrives.
  Atomics.store(word, 0, 1);
  listener.listen(1);
  Atomics.notify(word, 0, 1);
  await later(20);
  expect(told()).toBe(0);
  const heard = news();
  move();
  await heard;
  expect(told()).toBe(1);
});

test("nothing is told after the stop", async () => {
  const { listener, told, move } = fixture();
  listener.listen(0);
  listener.stop();
  move();
  await later(20);
  expect(told()).toBe(0);
});
