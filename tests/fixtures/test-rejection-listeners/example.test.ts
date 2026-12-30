import { expect, test } from "bun:test";

test("a file without a rejection runs", () => {
  expect(1 + 1).toBe(2);
});
