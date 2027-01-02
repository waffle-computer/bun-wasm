import { expect, test } from "bun:test";
import release from "./waffle-release-inputs.json";
import { assertExactHostInterface, packageHostInterface, parseHostInterface } from "./waffle-release-inputs";

const invalid = [undefined, null, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1", String(release.hostInterface), true, [], {}];
const required = parseHostInterface(release.hostInterface, "fixture inputs");

for (const value of invalid.concat([NaN, Infinity, -Infinity])) {
  test(`host interface parser rejects ${Bun.inspect(value)} without coercion`, () => {
    expect(() => parseHostInterface(value, "fixture")).toThrow("waffleHostInterface must be a positive safe integer");
  });
}

test("the parser accepts the full positive safe-integer domain and equality is exact", () => {
  expect(Number(parseHostInterface(Number.MAX_SAFE_INTEGER, "fixture"))).toBe(Number.MAX_SAFE_INTEGER);
  expect(packageHostInterface({ waffleHostInterface: release.hostInterface }, "fixture")).toBe(required);
  expect(() => assertExactHostInterface(parseHostInterface(1, "family"), parseHostInterface(2, "runtime"), "family")).toThrow("does not match runtime");
});
