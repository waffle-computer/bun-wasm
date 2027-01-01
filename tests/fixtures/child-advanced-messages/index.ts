// Messages of child processes with `serialization: "advanced"`, the default of `Bun.spawn`, beside those with JSON.
import { fork, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { inspect } from "node:util";

type Serialization = "json" | "advanced";
const file = Bun.fileURLToPath(new URL("./child.ts", import.meta.url));
const show = (value: unknown) => inspect(value, { depth: 5 }).replace(/\s+/g, " ");
/** Without the frames, whose text belongs to the browser. */
const errorOf = (error: Error) => ({ class: error.constructor.name, name: error.name, message: error.message, code: (error as { code?: unknown }).code, isError: error instanceof Error });

const shared = { times: new Date(5) };
const values: Record<string, unknown> = {
  "a Map with a Set": new Map<unknown, unknown>([["a", new Set([1, 2n])], [{ key: 1 }, null]]),
  dates: [new Date(0), new Date(NaN)],
  "numbers and undefined": { big: 12n, zero: -0, none: NaN, far: -Infinity, nothing: undefined, holes: [1, , 3] },
  bytes: [new Uint8Array(9).fill(7).subarray(3, 6), Buffer.from("héy"), new Float64Array([1.5]), new Float16Array([0.5]), new BigInt64Array([-1n]), new ArrayBuffer(3), new DataView(new ArrayBuffer(4), 1, 2)],
  "shared memory": [new Uint8Array(new SharedArrayBuffer(4), 1, 2).fill(9), Buffer.from(new SharedArrayBuffer(8), 2, 3).fill(7)],
  others: [/a/gi, Object(1), Object("s"), "\u2028\ud800"],
  null: null,
};
const errors = [new TypeError("wrong"), new DOMException("late", "AbortError")];
const refused: Record<string, unknown> = {
  "a function": () => 1, "a method": { run() {} }, "a symbol in it": { is: Symbol("s") }, "a promise": Promise.resolve(1), "a WeakMap": new WeakMap(), "a URL": new URL("http://localhost/"), headers: new Headers(),
  "a bigint alone": 1n, "a symbol alone": Symbol("s"), undefined: undefined,
};
function outcome(act: () => unknown): string {
  try { return String(act()); } catch (error) { return `${(error as Error).name} ${(error as { code?: unknown }).code}: ${(error as Error).message}`; }
}

async function ask(child: ChildProcess, message: unknown): Promise<unknown> {
  const answer = once(child, "message");
  child.send(message as object);
  return (await answer)[0];
}
async function talk(name: string, child: ChildProcess): Promise<void> {
  console.log(`== ${name}`);
  for (const [what, value] of Object.entries(values)) console.log(`${what}:`, show(await ask(child, value)));
  const [, copies] = await ask(child, errors) as [string, Error[]];
  console.log("errors:", show(copies.map(errorOf)), "their stacks:", copies.every((copy, index) => copy.stack === errors[index]!.stack));
  const cycle: Record<string, unknown> = { both: [shared, shared] };
  cycle.self = cycle;
  const [, copy] = await ask(child, cycle) as [string, { self: unknown; both: unknown[] }];
  console.log("a cycle:", copy.self === copy, "one object twice:", copy.both[0] === copy.both[1], "of its own:", copy.both[0] !== shared);
  console.log("a ring of 10000 objects:", await isRing(child, 10_000));
  console.log("changed by its getters:", show(await ask(child, changing())));
  for (const [what, value] of Object.entries(refused)) console.log(`${what}:`, outcome(() => child.send(value as object)));
  console.log("the child sends a function:", show(await ask(child, "send a function")));
  console.log("large:", await isWhole(child));
  child.disconnect();
  console.log("closed:", child.connected, outcome(() => child.send("late", error => console.log("told:", (error as { code?: string }).code))));
  console.log("exit:", (await once(child, "exit")).join());
}
/** Collections whose members change them while they are sent. */
function changing(): unknown[] {
  const map = new Map<unknown, unknown>([["a", { get x() { map.delete("b"); map.set("d", 4); return 1; } }], ["b", 2], ["c", 3]]);
  const set = new Set<unknown>([{ get x() { set.delete(2); set.add(4); return 1; } }, 2, 3]);
  return [map, set];
}
/** Linked objects, of which the last one leads back to the first. */
async function isRing(child: ChildProcess, count: number): Promise<boolean> {
  interface Link { number: number; next?: Link }
  const first: Link = { number: 0 };
  let last = first;
  while (last.number < count - 1) last = last.next = { number: last.number + 1 };
  last.next = first;
  const [, copy] = await ask(child, first) as [string, Link];
  let at = copy;
  for (let number = 0; number < count; number++, at = at.next!) if (at.number !== number) return false;
  return at === copy;
}
async function isWhole(child: ChildProcess): Promise<boolean> {
  const bytes = Buffer.alloc(5 * 2 ** 20, "0123456789abcdefghijklmnopqrstuvwxyz");
  const [, copy] = await ask(child, bytes) as [string, Buffer];
  return Buffer.isBuffer(copy) && copy.equals(bytes);
}

const quiet = ["ignore", "inherit", "inherit", "ipc"] as const;
await talk("fork", fork(file, { serialization: "advanced", stdio: quiet.slice() as [] }));
await talk("spawn", spawn(process.execPath, [file], { serialization: "advanced", stdio: quiet.slice() as [] }));

const json = fork(file, { stdio: quiet.slice() as [] });
console.log("== fork without the option:", show(await ask(json, { at: new Date(0), map: new Map([[1, 2]]), nothing: undefined })));
json.disconnect();
await once(json, "exit");

async function ofBun(serialization?: Serialization): Promise<void> {
  const answer = Promise.withResolvers<unknown>();
  const left = Promise.withResolvers<void>();
  const child = Bun.spawn({
    cmd: [process.execPath, file], stdio: ["ignore", "inherit", "inherit"], serialization,
    ipc(message, subprocess) { answer.resolve([message, subprocess === child, this === child]); },
    onDisconnect() { left.resolve(); },
  });
  child.send({ at: new Date(0), map: new Map([[1, 2n]]), nothing: undefined });
  console.log(`== Bun.spawn, ${serialization ?? "as it is"}:`, show(await answer.promise));
  child.disconnect();
  child.disconnect();
  await left.promise;
  console.log("closed:", child.connected, outcome(() => child.send("late")));
  console.log("exit:", await child.exited);
}
await ofBun();
await ofBun("advanced");
await ofBun("json");
for (const serialization of ["binary", 1]) {
  console.log(String(serialization), "|", outcome(() => fork(file, { serialization: serialization as Serialization })), "|", outcome(() => Bun.spawn({ cmd: [process.execPath, file], ipc() {}, serialization: serialization as Serialization })));
}
const without = Bun.spawn({ cmd: [process.execPath, "-e", ""] });
console.log("no channel:", without.connected, outcome(() => without.send("x")), without.disconnect());
await without.exited;
