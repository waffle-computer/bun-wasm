import { expect, test } from "vitest";
import { total } from "./cart";

test("adds the prices", () => expect(total([3, 4, 5])).toBe(12));
test("refuses a negative price", () => expect(() => total([2, -1])).toThrow("negative price"));
