/** The programs of the system that come when somebody first runs them. The runtime's own list has those that a start waits for. */
import type { PackageProgram, ProgramPackage } from "waffle/programs";
import type { ListedProgram } from "../../scripts/base-programs";

declare global {
  /** Written into the page by its build. */
  var __bunwasmSystemPrograms: readonly ListedProgram[] | undefined;
}

/** The hash makes a new address of a new build, so that no cache answers with the old one. */
function programOf({ id, path, aliases, prepared, copies }: ListedProgram, page: string): PackageProgram {
  const at = (file: string): URL => new URL(`/programs/${file}`, page);
  const wasm = at(`${id}.wasm`);
  wasm.searchParams.set("sha256", prepared.output.sha256);
  const receipt = copies ? { ...prepared, copies: copies.map(file => at(file).href) } : prepared;
  return { path, aliases, wasm, prepared: receipt };
}

export const systemPrograms = (listed = globalThis.__bunwasmSystemPrograms ?? [], page = location.href): ProgramPackage =>
  ({ name: "system", programs: listed.map(program => programOf(program, page)) });
