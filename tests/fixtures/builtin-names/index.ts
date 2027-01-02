// Every name that a module built into Bun exports, and every member of what they name: names.json and
// members.json say what Bun on Linux has. What bun-wasm lacks stands in exceptions.json with its reason,
// and a reason that nothing needs any more fails too, so that list only shrinks.
import members from "./members.json";
import names from "./names.json";
import exceptions from "./exceptions.json";
import { makeInstances } from "./instances.ts";

type Kinds = Record<string, readonly string[]>;
/** Why names are missing, and which: those of each owner in one text. */
type Reason = { why: string; missing: Record<string, string>; ofInstance?: boolean };

const isWasm = "wasi" in process.versions;
const wrong: string[] = [];

/** The names of one list that lack a reason, and the reasons that explain nothing. */
class Exceptions {
  readonly #reasons = new Map<string, string>();
  readonly #used = new Set<string>();

  constructor(reasons: readonly Reason[]) {
    if (!isWasm) return;
    for (const { why, missing } of reasons) {
      const keys = Object.entries(missing).flatMap(([owner, names]) => names.split(" ").map(name => `${owner} ${name}`));
      for (const key of keys) this.#reasons.set(key, why);
    }
  }

  excuse(owner: string, name: string): boolean {
    const key = `${owner} ${name}`;
    if (!this.#reasons.has(key)) return false;
    this.#used.add(key);
    return true;
  }

  get unused(): string[] { return Array.from(this.#reasons.keys()).filter(key => !this.#used.has(key)); }
}

const kindOf = (value: unknown) => (value === null ? "null" : typeof value);

function check(list: Exceptions, owner: string, kinds: Kinds, problemOf: (name: string, kind: string) => string | undefined) {
  for (const [kind, listed] of Object.entries(kinds)) {
    for (const name of listed) {
      const problem = problemOf(name, kind);
      if (problem !== undefined && !list.excuse(owner, name)) wrong.push(`${owner} ${name}: ${problem}`);
    }
  }
}

/** A module that isn't there has none of its names. */
const load = (name: string): Promise<Record<string, unknown>> => import(name).catch(() => ({}));

/** A name that lacks its module's value makes an import fail before the program starts. */
async function checkNames() {
  const list = new Exceptions(exceptions.names as unknown as Reason[]);
  for (const [name, kinds] of Object.entries(names)) {
    const exports = await load(name);
    check(list, name, kinds as Kinds, (key, kind) => {
      if (!(key in exports)) return "is not exported";
      return kindOf(exports[key]) === kind ? undefined : `is ${kindOf(exports[key])}, and in Bun ${kind}`;
    });
  }
  wrong.push(...list.unused.map(key => `exceptions.json, names: ${key} is there now`));
}

/** The object that an owner such as `node:sqlite.DatabaseSync#` means: `#` is a class's prototype. */
async function ownerOf(owner: string): Promise<unknown> {
  const isPrototype = owner.endsWith("#");
  const path = isPrototype ? owner.slice(0, -1) : owner;
  const module = Object.keys(names).filter(name => path === name || path.startsWith(`${name}.`)).sort((a, b) => b.length - a.length)[0];
  const root = module === undefined ? globalThis : (await load(module)).default;
  const keys = module === undefined ? path.split(".") : path.slice(module.length + 1).split(".").filter(Boolean);
  const value = keys.reduce<unknown>((object, key) => (object as Record<string, unknown> | undefined)?.[key], root);
  return isPrototype ? (value as { prototype?: unknown } | undefined)?.prototype : value;
}

const isObject = (value: unknown): value is object => (typeof value === "object" && value !== null) || typeof value === "function";

async function checkMembers() {
  const list = new Exceptions(exceptions.members as unknown as Reason[]);
  for (const [owner, kinds] of Object.entries(members)) {
    const object = owner === "globalThis" ? globalThis : await ownerOf(owner);
    check(list, owner, kinds as Kinds, name => (isObject(object) && name in object ? undefined : "is not there"));
  }
  wrong.push(...list.unused.map(key => `exceptions.json, members: ${key} is there now`));
}

/** What a reason says of an instance is looked up on a real one. */
async function checkInstances() {
  const instances = await makeInstances();
  const { missing } = (exceptions.members as unknown as Reason[]).find(reason => reason.ofInstance)!;
  for (const [owner, names] of Object.entries(missing)) {
    const instance = instances[owner.slice(0, -"#".length)] ?? {};
    for (const name of names.split(" ")) if (!(name in instance)) wrong.push(`${owner} ${name}: an instance doesn't have it either`);
  }
}

const count = (surface: Record<string, object>) => Object.values(surface).flatMap(kinds => Object.values(kinds as Kinds)).flat().length;

await checkNames();
await checkMembers();
await checkInstances();
if (wrong.length > 0) console.log(wrong.join("\n"));
console.log(`${Object.keys(names).length} modules with ${count(names)} names, and ${count(members)} members`);
console.log(wrong.length === 0 ? "Each is there or has its reason" : `${wrong.length} are wrong`);
process.exit(0);
