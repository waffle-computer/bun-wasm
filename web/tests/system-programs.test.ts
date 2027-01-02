import { expect, test } from "bun:test";
import type { ListedProgram } from "../../scripts/base-programs";
import { splitPrograms } from "../../scripts/runtime-files";
import { systemPrograms } from "../src/system-programs";

const PAGE = "https://page.test/";
const SHA = "a".repeat(64);
const program = (id: string, more: Partial<ListedProgram> = {}): ListedProgram => ({
  id, path: `/usr/bin/${id}`, aliases: [`/bin/${id}`],
  prepared: { revision: 8, source: { bytes: 1, sha256: SHA }, output: { bytes: 2, sha256: SHA }, profile: "ordinary", fork: null, functions: [] },
  ...more,
});

test("a start waits for bash alone, and no program is lost", () => {
  const { first, later } = splitPrograms(["init", "bash", "ls"].map(id => program(id)));
  expect(first.map(({ id }) => id)).toEqual(["bash"]);
  expect(later.map(({ id }) => id)).toEqual(["init", "ls"]);
});

test("a list without receipts stops the build", () => {
  expect(() => splitPrograms([{ ...program("ls"), prepared: undefined } as unknown as ListedProgram])).toThrow("no receipt for ls");
});

test("gives each program its names, its receipt and an address of its own build", () => {
  const { programs: [ls, dash] } = systemPrograms([program("ls"), program("dash", { copies: ["dash.fork.wasm"] })], PAGE);
  expect(ls).toMatchObject({ path: "/usr/bin/ls", aliases: ["/bin/ls"], prepared: program("ls").prepared });
  expect(ls!.wasm!.href).toBe(`${PAGE}programs/ls.wasm?sha256=${SHA}`);
  expect(dash!.prepared).toMatchObject({ copies: [`${PAGE}programs/dash.fork.wasm`] });
});
