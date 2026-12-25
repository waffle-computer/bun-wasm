import { expect, test } from "vitest";
import { total } from "./cart";

test("is wrong", () => expect(total([2, 3])).toBe(99));
