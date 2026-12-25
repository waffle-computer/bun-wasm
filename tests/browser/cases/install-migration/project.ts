/** A project in a folder of its own, a registry on this machine, and what Bun makes of its lockfile. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Outcome, outcomeOf } from "./command.ts";

export const LOCKFILE = "bun.lock";
const INTEGRITY = /sha512-[A-Za-z0-9+/=]+/g;

export class Project {
  readonly folder = mkdtempSync(join(tmpdir(), "bun-wasm-migration-"));
  constructor(private readonly registry: string, private readonly env: Readonly<Record<string, string>> = {}) {}

  write(files: Readonly<Record<string, string>>): void {
    for (const [file, text] of Object.entries(files)) {
      const path = join(this.folder, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
  }
  read(file: string): string { return readFileSync(join(this.folder, file), "utf8"); }
  has(file: string): boolean { return existsSync(join(this.folder, file)); }
  run(...args: string[]): Promise<Outcome> { return outcomeOf(this.folder, args, { NPM_CONFIG_REGISTRY: this.registry, ...this.env }); }

  /** Answers the new lockfile. */
  async migrated(): Promise<string> {
    const { code, output } = await this.run("pm", "migrate");
    assert.equal(code, 0, output);
    return this.read(LOCKFILE);
  }
  /** An install that may not change the lockfile. */
  async installsAsItIs(...args: string[]): Promise<void> {
    const before = this.read(LOCKFILE);
    const { code, output } = await this.run("install", "--frozen-lockfile", ...args);
    assert.equal(code, 0, output);
    assert.equal(this.read(LOCKFILE), before);
  }
  remove(): void { rmSync(this.folder, { recursive: true, force: true }); }
}

/** Packages are compressed when a test runs, so their hashes depend on its zlib. The address of the registry changes too. */
export const comparable = (lockfile: string, registry: string): string => lockfile.replace(INTEGRITY, "INTEGRITY").replaceAll(registry, "REGISTRY");
