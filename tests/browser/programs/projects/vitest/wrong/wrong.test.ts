import { expect, it } from "vitest";
it("is wrong", function isWrong() {
  expect({ a: 1, b: [1, 2] }).toEqual({ a: 1, b: [1, 3] });
});
