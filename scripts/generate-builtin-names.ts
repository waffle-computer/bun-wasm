#!/usr/bin/env bun
// Writes what the modules built into Bun, and its globals, have, for tests/fixtures/builtin-names:
// names.json is what an import can name, members.json is the members of that, of Bun, of process and
// of the global classes, each by its kind. Run it with the Bun that vendor/bun is made from.
import { writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";

type Surface = Record<string, Record<string, string[]>>;

const ROOT = join(import.meta.dirname, "..");
const FIXTURE = join(ROOT, "tests/fixtures/builtin-names");
const PREFIX_ONLY = ["node:sqlite", "node:test"];
// What every function and every class has, and the `stack` of an error, which each engine keeps elsewhere.
const COMMON = new Set(["length", "name", "prototype", "arguments", "caller", "constructor", "stack"]);
// These hold what the program was started with, not what Bun is. The class of standard input depends on what it is.
const VARYING = new Set(["Bun.env", "process.env", "Bun.argv", "process.argv", "process.execArgv", "process.config", "process.report", "process.stdin", "module.builtinModules"]);
// The language's own classes come from the browser.
const LANGUAGE = /^(?:Array|ArrayBuffer|Atomics|Big.*|Boolean|DataView|Date|.*Error|FinalizationRegistry|Float.*|Int\d.*|Intl|Iterator|JSON|Map|Math|Number|Object|Promise|Proxy|Reflect|RegExp|Set|SharedArrayBuffer|String|Symbol|Temporal|Uint(?!8Array).*|Weak.*|WebAssembly|.*DisposableStack)$/;
const BUN_ERRORS = new Set(["BuildError", "ResolveError"]);

const kindOf = (value: unknown) => (value === null ? "null" : typeof value);
const isOwner = (value: unknown): value is object => (typeof value === "object" && value !== null) || typeof value === "function";
const isListed = (key: string | symbol): key is string => typeof key === "string" && !COMMON.has(key) && !key.startsWith("_") && !/^\d+$/.test(key);

function add(surface: Surface, owner: string, kind: string, name: string) {
  const kinds = (surface[owner] ??= {});
  (kinds[kind] ??= []).push(name);
}

const modules = Array.from(new Set(builtinModules.concat(PREFIX_ONLY))).toSorted();

async function exportsOf(): Promise<Surface> {
  const surface: Surface = {};
  for (const name of modules) {
    const exports = await import(name) as Record<string, unknown>;
    for (const key of Object.keys(exports).toSorted()) add(surface, name, kindOf(exports[key]), key);
  }
  return surface;
}

function addMembers(surface: Surface, seen: Set<object>, owner: string, value: unknown, isDeep: boolean) {
  if (!isOwner(value) || seen.has(value) || VARYING.has(owner)) return;
  seen.add(value);
  const properties = Object.getOwnPropertyDescriptors(value) as Record<string, PropertyDescriptor>;
  for (const key of Reflect.ownKeys(properties).filter(isListed).toSorted()) {
    const member = properties[key]!;
    add(surface, owner, "value" in member ? kindOf(member.value) : "accessor", key);
    if (isDeep) addMembers(surface, seen, `${owner}.${key}`, member.value, false);
  }
  const prototype: unknown = typeof value === "function" ? properties.prototype?.value : undefined;
  addMembers(surface, seen, `${owner}#`, prototype, false);
}

/** An object that several names share counts where it comes first. */
async function membersOf(): Promise<Surface> {
  const surface: Surface = {};
  const seen = new Set<object>([Object.prototype, Function.prototype, Array.prototype, globalThis]);
  addMembers(surface, seen, "Bun", Bun, true);
  addMembers(surface, seen, "process", process, true);
  for (const name of Object.getOwnPropertyNames(globalThis).filter(isListed).toSorted()) {
    const value = (globalThis as Record<string, unknown>)[name];
    add(surface, "globalThis", kindOf(value), name);
    if (!LANGUAGE.test(name) || BUN_ERRORS.has(name)) addMembers(surface, seen, name, value, false);
  }
  for (const name of modules) addMembers(surface, seen, name, (await import(name) as { default?: unknown }).default, true);
  return surface;
}

/** One line for each owner, so that a change shows what it is about. */
function write(file: string, surface: Surface) {
  const lines = Object.entries(surface).map(([owner, kinds]) => `  ${JSON.stringify(owner)}: ${JSON.stringify(kinds)}`);
  writeFileSync(join(FIXTURE, file), `{\n${lines.join(",\n")}\n}\n`);
}

write("names.json", await exportsOf());
write("members.json", await membersOf());
process.exit(0);
