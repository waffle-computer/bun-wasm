import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { total } from "./cart";

vi.mock(import("./cart"), async original => ({ ...await original(), total: () => 42 }));
it("replaces a module", () => expect(total([])).toBe(42));
it("reads a file", async () => expect(JSON.parse(await readFile("package.json", "utf8"))).toMatchObject({ name: "tested" }));
it.each([[1, 1, 2], [2, 3, 5]])("%i + %i", (a, b, sum) => expect(a + b).toBe(sum));
