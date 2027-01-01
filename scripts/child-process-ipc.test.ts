import { expect, test } from "bun:test";
import { load, service } from "./spawn-runtime-proc-fixture";

test("fork creates its implicit JSON IPC channel before the child starts", async () => {
  const fake = service();
  const { module, pump } = load(fake);
  const child = module.nodeChildProcess().fork("child.ts");
  expect(child.connected).toBe(true);
  expect(typeof child.send).toBe("function");
  const request = fake.children.get(child.pid)!.request;
  expect(JSON.parse(request.env.BUNWASM_IPC_CHANNEL!)).toMatchObject({ input: expect.any(Number), output: expect.any(Number) });
  child.kill("SIGKILL");
  await pump();
  expect(fake.open()).toBe(0);
});

function setup() {
  const fake = service();
  const loaded = load(fake);
  const child = loaded.module.nodeChildProcess().fork("child.ts", [], { silent: true });
  const record = fake.children.get(child.pid)!;
  const descriptors = JSON.parse(record.request.env.BUNWASM_IPC_CHANNEL!);
  return { fake, ...loaded, child, record, descriptors };
}

test("JSON frames, asynchronous send callbacks and messages use separate child descriptors", async () => {
  const { fake, pump, pumpTurn, child, record, descriptors } = setup();
  let callback = false;
  const messages: unknown[] = [];
  child.on("message", (message: unknown) => messages.push(message));
  child.send({ dynamic: ["界", 17, null] }, (error: unknown) => { expect(error).toBeNull(); callback = true; });
  expect(callback).toBe(false);
  expect(fake.childRead(record, descriptors.input)).toBe('{"dynamic":["界",17,null]}\n');
  fake.childWrite(record, descriptors.output, '{"reply":73}\n{"reply":74}\n');
  pumpTurn();
  await Promise.resolve();
  expect(callback).toBe(true);
  expect(messages).toEqual([{ reply: 73 }, { reply: 74 }]);
  fake.exit(record, 0);
  await pump();
  expect(child.connected).toBe(false);
  expect(fake.open()).toBe(0);
});

test("partial and blocked writes preserve message/callback order through disconnect", async () => {
  const { fake, pump, pumpTurn, child, record, descriptors } = setup();
  const write = fake.native.procWrite;
  const callbacks: number[] = [];
  let writable = false;
  fake.native.procWrite = (fd: number, bytes: Uint8Array) => writable ? write(fd, bytes.subarray(0, 3)) : -6;
  const large = "x".repeat(130 * 1024);
  expect(child.send({ large }, () => callbacks.push(1))).toBe(false);
  child.send({ last: 2 }, () => callbacks.push(2));
  child.disconnect();
  expect(child.connected).toBe(false);
  expect(callbacks).toEqual([]);
  writable = true;
  let partial = true;
  fake.native.procWrite = (fd: number, bytes: Uint8Array) => {
    const count = write(fd, partial ? bytes.subarray(0, 3) : bytes);
    partial = false;
    return count;
  };
  pumpTurn();
  await Promise.resolve();
  let frames = "";
  for (;;) {
    const chunk = fake.childRead(record, descriptors.input);
    if (chunk === null || chunk === "") break;
    frames += chunk;
  }
  expect(frames).toBe(JSON.stringify({ large }) + '\n{"last":2}\n');
  expect(fake.childRead(record, descriptors.input)).toBeNull();
  expect(callbacks).toEqual([1, 2]);
  fake.exit(record, 0);
  await pump();
  expect(fake.open()).toBe(0);
});

test("child exit drains messages and fails pending sends once without leaking descriptors", async () => {
  const { fake, pump, child, record, descriptors } = setup();
  const errors: unknown[] = [];
  const messages: unknown[] = [];
  let disconnected = 0;
  child.on("disconnect", () => disconnected++);
  child.on("message", (value: unknown) => messages.push(value));
  fake.native.procWrite = () => -6;
  child.send({ queued: true }, (error: unknown) => errors.push(error));
  fake.childWrite(record, descriptors.output, '{"beforeExit":true}\n');
  fake.exit(record, 0);
  await pump();
  expect(messages).toEqual([{ beforeExit: true }]);
  expect(errors).toHaveLength(1);
  expect(errors[0]).toMatchObject({ code: "ERR_IPC_CHANNEL_CLOSED" });
  expect(disconnected).toBe(1);
  expect(child.connected).toBe(false);
  expect(fake.open()).toBe(0);
});

test("exited child drains every separate frame through EOF before terminal events", async () => {
  const { fake, pump, child, record, descriptors } = setup();
  const messages: number[] = [];
  const callbacks: number[] = [];
  const terminalCounts: number[] = [];
  const inputPipe = record.held.get(descriptors.output)!.pipe;
  const outputPipe = record.held.get(descriptors.input)!.pipe;
  const parentInput = Array.from(fake.pipes).find(([, entry]) => entry.pipe === inputPipe && !entry.write)![0];
  const parentOutput = Array.from(fake.pipes).find(([, entry]) => entry.pipe === outputPipe && entry.write)![0];
  const reads = fake.native.procRead;
  const closes = fake.native.procClose;
  const closedDescriptors: number[] = [];
  let eof = 0;
  fake.native.procRead = (fd: number) => {
    const bytes = reads(fd);
    if (fd === parentInput && bytes === 0) eof++;
    return bytes;
  };
  fake.native.procClose = (fd: number) => { closedDescriptors.push(fd); return closes(fd); };
  fake.native.procWrite = () => -6;
  child.on("message", (message: { index: number }) => messages.push(message.index));
  child.on("disconnect", () => terminalCounts.push(messages.length));
  child.on("exit", () => terminalCounts.push(messages.length));
  const closed = new Promise<void>(resolve => child.once("close", () => { terminalCounts.push(messages.length); resolve(); }));
  for (let index = 0; index < 3; index++) child.send({ pending: index }, (error: unknown) => {
    expect(error).toMatchObject({ code: "ERR_IPC_CHANNEL_CLOSED" });
    callbacks.push(index);
  });
  for (let index = 0; index < 257; index++) fake.childWrite(record, descriptors.output, JSON.stringify({ index }) + "\n");
  fake.exit(record, 0);
  await pump();
  await closed;
  expect(messages).toEqual(Array.from({ length: 257 }, (_, index) => index));
  expect(terminalCounts).toEqual([257, 257, 257]);
  expect(callbacks).toEqual([0, 1, 2]);
  expect(eof).toBe(1);
  expect(closedDescriptors.filter(fd => fd === parentInput)).toHaveLength(1);
  expect(closedDescriptors.filter(fd => fd === parentOutput)).toHaveLength(1);
  expect(child.connected).toBe(false);
  expect(fake.open()).toBe(0);
});

test("live child reads remain fair before the unlimited terminal drain", async () => {
  const { fake, pump, pumpTurn, child, record, descriptors } = setup();
  const messages: number[] = [];
  child.on("message", (message: { index: number }) => messages.push(message.index));
  for (let index = 0; index < 129; index++) fake.childWrite(record, descriptors.output, JSON.stringify({ index }) + "\n");
  pumpTurn();
  await Promise.resolve();
  expect(messages).toEqual(Array.from({ length: 32 }, (_, index) => index));
  expect(child.connected).toBe(true);
  fake.exit(record, 0);
  await pump();
  expect(messages).toEqual(Array.from({ length: 129 }, (_, index) => index));
  expect(fake.open()).toBe(0);
});

test("closed send reports callback or error asynchronously, never both", async () => {
  const { fake, pump, child, record } = setup();
  child.disconnect();
  const emitted: unknown[] = [];
  child.on("error", (error: unknown) => emitted.push(error));
  let called = 0;
  expect(child.send("late", (error: unknown) => { called++; expect(error).toMatchObject({ code: "ERR_IPC_CHANNEL_CLOSED" }); })).toBe(false);
  expect(called).toBe(0);
  await Promise.resolve();
  expect(called).toBe(1);
  expect(emitted).toEqual([]);
  expect(child.send("late")).toBe(false);
  await Promise.resolve();
  expect(emitted).toHaveLength(1);
  expect(emitted[0]).toMatchObject({ code: "ERR_IPC_CHANNEL_CLOSED" });
  fake.exit(record, 0);
  await pump();
  expect(fake.open()).toBe(0);
});

test("handles, values without a form in JSON and unknown serializations are refused before writing", async () => {
  const { fake, pump, child, record, descriptors, module } = setup();
  expect(() => module.nodeChildProcess().fork("child.ts", [], { serialization: "binary" })).toThrow("The property 'options.serialization' must be one of: undefined, 'json', 'advanced'. Received 'binary'");
  expect(() => module.spawn({ cmd: ["bun"], ipc() {}, serialization: "binary" })).toThrow('serialization must be "json" or "advanced"');
  expect(() => child.send({ a: 1 }, {})).toThrow(/handle passing/);
  expect(() => child.send(undefined)).toThrow('The "message" argument must be specified');
  expect(() => child.send({ bigint: 1n })).toThrow();
  const cycle: { self?: unknown } = {}; cycle.self = cycle;
  expect(() => child.send(cycle)).toThrow();
  expect(fake.childRead(record, descriptors.input)).toBe("");
  expect(fake.children.size).toBe(1);
  child.disconnect();
  fake.exit(record, 0);
  await pump();
  expect(fake.open()).toBe(0);
});

test("serialization reentrancy cannot enqueue bytes after disconnect", async () => {
  const { fake, pump, child, record } = setup();
  let error: unknown;
  expect(child.send({ toJSON() { child.disconnect(); return {}; } }, (value: unknown) => error = value)).toBe(false);
  await Promise.resolve();
  expect(error).toMatchObject({ code: "ERR_IPC_CHANNEL_CLOSED" });
  fake.exit(record, 0);
  await pump();
  expect(fake.open()).toBe(0);
});

test("child listener-held liveness follows actual message/disconnect listener counts", async () => {
  const { EventEmitter } = await import("node:events");
  const fake = service();
  const { ipc, waiters, pump } = load(fake);
  const input = fake.native.procPipe(true) as [number, number];
  const output = fake.native.procPipe(false) as [number, number];
  const target = new EventEmitter();
  const channel = ipc.open(target, { input: input[0], output: output[1], serialization: "json" }, true);
  expect(waiters[0]!.ref).toBe(false);
  const listener = () => {};
  target.on("message", listener);
  expect(waiters[0]!.ref).toBe(true);
  target.removeListener("message", listener);
  expect(waiters[0]!.ref).toBe(false);
  target.once("disconnect", listener);
  expect(waiters[0]!.ref).toBe(true);
  channel.unref();
  expect(waiters[0]!.ref).toBe(false);
  channel.ref();
  expect(waiters[0]!.ref).toBe(true);
  channel.close();
  fake.native.procClose(input[1]);
  fake.native.procClose(output[0]);
  await pump();
  expect(fake.open()).toBe(0);
});

test("a message that comes before the child listens waits for its listener", async () => {
  const { EventEmitter } = await import("node:events");
  const fake = service();
  const { ipc, waiters, pump, pumpTurn } = load(fake);
  const input = fake.native.procPipe(true) as [number, number];
  const output = fake.native.procPipe(false) as [number, number];
  const target = new EventEmitter();
  const channel = ipc.open(target, { input: input[0], output: output[1], serialization: "json" }, true);
  fake.native.procWrite(input[1], new TextEncoder().encode('"early"\n'));
  await pump();
  expect(waiters[0]!.subscriptions!().length).toBe(0);
  const heard: unknown[] = [];
  target.once("message", message => heard.push(message));
  pumpTurn();
  await Promise.resolve();
  expect(heard).toEqual(["early"]);
  channel.close();
  fake.native.procClose(input[1]);
  fake.native.procClose(output[0]);
  await pump();
  expect(fake.open()).toBe(0);
});

test("incremental JSON decoder preserves split UTF8, and independent forks never share frames", async () => {
  const first = setup();
  const second = first.module.nodeChildProcess().fork("other.ts", [], { silent: true });
  const secondRecord = first.fake.children.get(second.pid)!;
  const secondFds = JSON.parse(secondRecord.request.env.BUNWASM_IPC_CHANNEL!);
  const got: unknown[] = [];
  first.child.on("message", (value: unknown) => got.push([1, value]));
  second.on("message", (value: unknown) => got.push([2, value]));
  const bytes = new TextEncoder().encode('{"text":"界"}\n');
  const entry = first.record.held.get(first.descriptors.output)!;
  for (const byte of bytes) entry.pipe.chunks.push(new Uint8Array([byte]));
  first.fake.childWrite(secondRecord, secondFds.output, '{"text":"other"}\n');
  first.pumpTurn();
  await Promise.resolve();
  expect(got).toEqual([[1, { text: "界" }], [2, { text: "other" }]]);
  first.fake.exit(first.record, 0);
  first.fake.exit(secondRecord, 0);
  await first.pump();
  expect(first.fake.open()).toBe(0);
});

test("spawn admission failure closes every IPC end and emits only the spawn error", async () => {
  const fake = service({ failSpawn: -44 });
  const { module, waiters } = load(fake);
  const child = module.nodeChildProcess().fork("missing.ts", [], { silent: true });
  const error = await new Promise(resolve => child.once("error", resolve));
  expect(error).toMatchObject({ code: "ENOENT" });
  expect(child.connected).toBe(false);
  expect(waiters).toHaveLength(0);
  expect(fake.open()).toBe(0);
});

test("a closed reader fails the callback of a send with EPIPE, and is no error of the child, as in Bun", async () => {
  const { fake, pump, child, record, descriptors } = setup();
  fake.childClose(record, descriptors.input);
  const errors: unknown[] = [];
  child.on("error", (error: unknown) => errors.push(["event", error]));
  expect(child.send({ rejected: true }, (error: unknown) => errors.push(error))).toBe(false);
  // The channel ends with what the child has written, as in Bun and Node.
  expect(child.connected).toBe(true);
  expect(errors).toEqual([]);
  await Promise.resolve();
  expect(errors).toHaveLength(1);
  expect(errors[0]).toMatchObject({ code: "EPIPE" });
  fake.exit(record, 0);
  await pump();
  expect(child.connected).toBe(false);
  expect(errors).toHaveLength(1);
  expect(fake.open()).toBe(0);
});

test("fork forwards ordered raw execArgv, with inheritance, explicit replacement and sibling isolation", async () => {
  const fake = service();
  const parent = ["--conditions=parent", "--conditions", "--require=condition-name"];
  const { module, pump } = load(fake, { execArgv: parent });
  const explicit = ["--conditions", "--no-deprecation", "--conditions=child"];
  const children = [
    module.nodeChildProcess().fork("child.ts", ["--conditions=app"]),
    module.nodeChildProcess().fork("child.ts", [], { execArgv: [] }),
    module.nodeChildProcess().fork("child.ts", [], { execArgv: explicit }),
  ];
  try {
    const requests = children.map(child => fake.children.get(child.pid)!.request.argv);
    expect(requests).toEqual([
      ["bun"].concat(parent, ["child.ts", "--conditions=app"]),
      ["bun", "child.ts"],
      ["bun"].concat(explicit, ["child.ts"]),
    ]);
    expect(parent).toEqual(["--conditions=parent", "--conditions", "--require=condition-name"]);
    expect(explicit).toEqual(["--conditions", "--no-deprecation", "--conditions=child"]);
  } finally {
    for (const child of children) child.kill("SIGKILL");
    await pump();
    expect(fake.open()).toBe(0);
  }
});

/** The longest text that a message can have, in characters. */
const LONGEST = 160 * 2 ** 20;

test("messages of more than 64 Mi characters go both ways, in pieces, and the callback comes once", async () => {
  const { fake, pump, pumpTurn, child, record, descriptors } = setup();
  const text = "é😀".repeat(23 * 2 ** 20), sizes: number[] = [], callbacks: unknown[] = [], messages: unknown[] = [];
  const write = fake.native.procWrite;
  fake.native.procWrite = (fd: number, bytes: Uint8Array) => { sizes.push(bytes.length); return write(fd, bytes); };
  child.on("message", (message: unknown) => messages.push(message));
  child.send({ text }, (error: unknown) => callbacks.push(error));
  let line = "";
  while (!line.endsWith("\n")) {
    pumpTurn();
    line += fake.childRead(record, descriptors.input);
  }
  await Promise.resolve();
  expect(line === JSON.stringify({ text }) + "\n").toBe(true);
  expect(Math.max(...sizes)).toBeLessThanOrEqual(2 ** 20);
  expect(callbacks).toEqual([null]);
  fake.childWrite(record, descriptors.output, line);
  fake.childWrite(record, descriptors.output, '"next"\n');
  while (messages.length < 2) { pumpTurn(); await Promise.resolve(); }
  expect((messages[0] as { text: string }).text === text).toBe(true);
  expect(messages[1]).toBe("next");
  fake.exit(record, 0);
  await pump();
}, 120_000);

test("a message that is too large throws, and the channel goes on", async () => {
  const { fake, pump, child, record, descriptors } = setup();
  const errors: unknown[] = [];
  child.on("error", (error: unknown) => errors.push(error));
  for (const message of ["x".repeat(LONGEST), { text: "x".repeat(LONGEST) }, "\"".repeat(LONGEST / 2)]) {
    expect(() => child.send(message, () => errors.push("callback"))).toThrow(expect.objectContaining({ code: "ERR_IPC_MESSAGE_TOO_LARGE" }));
  }
  expect(child.connected).toBe(true);
  child.send("next");
  expect(fake.childRead(record, descriptors.input)).toBe('"next"\n');
  fake.exit(record, 0);
  await pump();
  expect(errors).toEqual([]);
}, 120_000);

test("a message whose text is too long for the engine is too large, and an error of its own code stays", async () => {
  const { fake, pump, child, record } = setup();
  const sent = (error: unknown) => () => child.send({ toJSON() { throw error; } });
  // As V8, SpiderMonkey and JavaScriptCore throw them from JSON.stringify.
  for (const message of ["Invalid string length", "allocation size overflow", "Out of memory"]) {
    expect(sent(new RangeError(message))).toThrow(expect.objectContaining({ code: "ERR_IPC_MESSAGE_TOO_LARGE" }));
  }
  const own = new RangeError("of the message's own code");
  expect(sent(own)).toThrow(own);
  expect(child.connected).toBe(true);
  fake.exit(record, 0);
  await pump();
});

const CLOSED = expect.objectContaining({ code: "ERR_IPC_CHANNEL_CLOSED" });
test("a long message that nobody takes any more fails its callback only, and a send after it is an error", async () => {
  const { fake, pump, child, record } = setup();
  const errors: unknown[] = [], callbacks: unknown[] = [];
  child.on("error", (error: unknown) => errors.push(error));
  fake.native.procWrite = () => -6;
  child.send("x".repeat(2 ** 20));
  child.send("last", (error: unknown) => callbacks.push(error));
  fake.exit(record, 0);
  await pump();
  expect(callbacks).toEqual([CLOSED]);
  expect(errors).toEqual([]);
  child.send("later");
  await pump();
  expect(errors).toEqual([CLOSED]);
});

/** A child of either API with its channel, and what the program sees of it in order. */
const APIS = ["Bun.spawn", "spawn"] as const;
function watched(api: typeof APIS[number], options: object = {}) {
  const fake = service(), loaded = load(fake), seen: unknown[] = [];
  function bunChild() {
    const child = loaded.module.spawn({ cmd: ["bun"], stdio: ["ignore", "ignore", "ignore"], ipc: (message: unknown) => seen.push(message), onDisconnect: () => seen.push("disconnect"),
      onExit: (exited: { exitCode: number | null }) => seen.push(`onExit ${exited.exitCode}`), ...options });
    void child.exited.then(() => seen.push("exited"));
    return child;
  }
  function nodeChild() {
    const child = loaded.module.nodeChildProcess().spawn("bun", [], { stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "advanced", ...options });
    for (const name of ["disconnect", "exit"]) child.on(name, () => seen.push(name));
    return child.on("message", (message: unknown) => seen.push(message));
  }
  const child = api === "Bun.spawn" ? bunChild() : nodeChild();
  const record = fake.children.get(child.pid)!;
  const ends = JSON.parse(record.request.env.BUNWASM_IPC_CHANNEL!) as { input: number; output: number };
  return { ...loaded, fake, child, record, ends, seen, isAlive: () => Array.from(loaded.waiters).some(waiter => waiter.ref) };
}

for (const api of APIS) test(`${api}: the channel of a child keeps the parent alive only while the child does`, async () => {
  const { fake, child, record, isAlive, pump, pumpTurn } = watched(api);
  expect(isAlive()).toBe(true);
  child.unref();
  expect(isAlive()).toBe(false);
  child.ref();
  expect(isAlive()).toBe(true);
  child.unref();
  const write = fake.native.procWrite;
  fake.native.procWrite = () => -6;
  child.send("waits");
  expect(isAlive()).toBe(true);
  fake.native.procWrite = write;
  pumpTurn();
  expect(isAlive()).toBe(false);
  if (api === "spawn") {
    child.channel.ref();
    expect(isAlive()).toBe(true);
  }
  fake.exit(record, 0);
  await pump();
});

for (const api of APIS) test(`${api}: the program learns of the exit after the last message`, async () => {
  const { fake, child, record, ends, seen, pump } = watched(api);
  fake.childWrite(record, ends.output, '{"root":0,"nodes":[["string","last"]]}\n');
  fake.exit(record, 3);
  await pump();
  await Bun.sleep(0);
  expect(seen).toEqual(["last", "disconnect"].concat(api === "spawn" ? ["exit"] : ["exited", "onExit 3"]));
  expect(child.exitCode).toBe(3);
});

const LAST_MESSAGES = [
  { name: "Bun.spawn", api: "Bun.spawn", options: {}, line: '{"root":0,"nodes":[["string","last"]]}\n' },
  { name: "Bun.spawn with JSON", api: "Bun.spawn", options: { serialization: "json" }, line: '"last"\n' },
  { name: "node with structured clones", api: "spawn", options: {}, line: '{"root":0,"nodes":[["string","last"]]}\n' },
  { name: "node with JSON", api: "spawn", options: { serialization: "json" }, line: '"last"\n' },
] as const;
for (const { name, api, options, line } of LAST_MESSAGES) test(`${name}: a send that fails doesn't cost the last message of the child`, async () => {
  const { fake, child, record, ends, seen, pump } = watched(api, options);
  const said: unknown[] = [];
  const callback = (which: string) => (error: { code?: string } | null) => said.push([which, error?.code]);
  fake.childWrite(record, ends.output, line);
  fake.exit(record, 3);
  child.send(name.includes("JSON") ? "x".repeat(2 ** 20) : Buffer.alloc(2 ** 20));
  child.send("small", callback("refused"));
  // An error event without a listener would be thrown here.
  child.send("without a callback");
  expect(child.connected).toBe(true);
  await pump();
  await Bun.sleep(0);
  expect(seen).toEqual(["last", "disconnect"].concat(api === "spawn" ? ["exit"] : ["exited", "onExit 3"]));
  expect(said).toEqual([["refused", "ERR_IPC_CHANNEL_CLOSED"]]);
  expect([child.connected, fake.open()]).toEqual([false, 0]);
});

test("writes that wait fail once when the child has left, and what it wrote comes after", async () => {
  const { fake, child, record, ends, seen, pump } = watched("spawn");
  const write = fake.native.procWrite;
  fake.native.procWrite = () => -6;
  for (const name of ["first", "second"]) child.send(name, (error: { code?: string } | null) => seen.push([name, error?.code]));
  fake.native.procWrite = write;
  for (const text of ["one", "two"]) fake.childWrite(record, ends.output, `{"root":0,"nodes":[["string","${text}"]]}\n`);
  fake.exit(record, 0);
  child.send("third", (error: { code?: string } | null) => seen.push(["third", error?.code]));
  await pump();
  expect(seen).toEqual([["first", "EPIPE"], ["second", "EPIPE"], ["third", "EPIPE"], "one", "two", "disconnect", "exit"]);
});

test("a program that disconnects after a failed send reads nothing any more, as in Bun", async () => {
  const { fake, child, record, ends, seen, pump } = watched("spawn");
  fake.childWrite(record, ends.output, '{"root":0,"nodes":[["string","last"]]}\n');
  fake.exit(record, 0);
  child.send("small");
  child.disconnect();
  expect(child.connected).toBe(false);
  await pump();
  expect(seen).toEqual(["disconnect", "exit"]);
  expect(fake.open()).toBe(0);
});

test("a child without listeners learns from a failed send that its parent has left", async () => {
  const { EventEmitter } = await import("node:events");
  const fake = service();
  const { ipc, pumpTurn } = load(fake);
  const input = fake.native.procPipe(true) as [number, number];
  const output = fake.native.procPipe(false) as [number, number];
  const channel = ipc.open(new EventEmitter(), { input: input[0], output: output[1], serialization: "json" }, true);
  fake.native.procClose(input[1]);
  fake.native.procClose(output[0]);
  pumpTurn();
  expect(channel.connected).toBe(true);
  channel.send("to nobody");
  pumpTurn();
  expect(channel.connected).toBe(false);
  expect(fake.open()).toBe(0);
});

for (const api of APIS) test(`${api}: a child that leaves during a long send is no error`, async () => {
  const { fake, child, record, seen, pump } = watched(api);
  fake.native.procWrite = () => -6;
  child.send(Buffer.alloc(2 ** 20));
  fake.exit(record, 0);
  // An error event without a listener would be thrown here.
  await pump();
  expect(seen.slice(0, 1)).toEqual(["disconnect"]);
});

test("Bun.spawn reads its listeners once and refuses wrong ones before it starts anything", async () => {
  const fake = service(), { module, waiters } = load(fake);
  const cmd = ["bun"], ipc = () => {};
  const refused = (name: string) => expect.objectContaining({ code: "ERR_INVALID_ARG_TYPE", message: `${name} must be a function or undefined` });
  for (const name of ["onDisconnect", "onExit"]) for (const value of [1, 0, false, {}, "x"]) {
    expect(() => module.spawn({ cmd, ipc, [name]: value })).toThrow(refused(name));
    expect(() => module.spawnSync({ cmd, [name]: value })).toThrow(refused(name));
  }
  const failure = new Error("of the program");
  expect(() => module.spawn({ cmd, ipc, get onDisconnect() { throw failure; } })).toThrow(failure);
  expect([fake.children.size, fake.open(), waiters.length]).toEqual([0, 0, 0]);
  let reads = 0;
  module.spawn({ cmd, ipc, get onDisconnect() { reads += 1; return ""; }, onExit: null });
  // Bun has no channel for something that is no function.
  expect(module.spawn({ cmd, ipc: 1 }).connected).toBe(false);
  expect(reads).toBe(1);
});

/** The two ends of a channel as `fork` or `Bun.spawn` makes it, where the child sends back what it gets. */
function echoing(start: (module: ReturnType<typeof load>["module"]) => { pid: number }) {
  const fake = service();
  const loaded = load(fake);
  const child = start(loaded.module);
  const record = fake.children.get(child.pid)!;
  const { input, output, serialization } = JSON.parse(record.request.env.BUNWASM_IPC_CHANNEL!);
  const answer = async () => {
    const line = fake.childRead(record, input);
    if (line) fake.childWrite(record, output, line);
    loaded.pumpTurn();
    await Promise.resolve();
  };
  const end = async () => {
    fake.exit(record, 0);
    await loaded.pump();
    expect(fake.open()).toBe(0);
  };
  return { ...loaded, child, serialization, answer, end };
}

const graph = () => {
  const shared = { times: new Date(5) };
  const value = { map: new Map<unknown, unknown>([[1n, new Set(["a"])]]), nothing: undefined, zero: -0, both: [shared, shared], bytes: Buffer.from("héy").subarray(1),
    floats: new Float64Array([1.5]), wrong: new RangeError("far"), stopped: new DOMException("late", "AbortError"), self: null as unknown };
  value.self = value;
  return value;
};
function expectGraph(received: ReturnType<typeof graph>) {
  expect(received.self).toBe(received);
  expect(received.map.get(1n)).toEqual(new Set(["a"]));
  expect(Object.hasOwn(received, "nothing")).toBe(true);
  expect(Object.is(received.zero, -0)).toBe(true);
  expect(received.both[0]).toBe(received.both[1]!);
  expect(received.both[0]!.times.getTime()).toBe(5);
  expect(Buffer.isBuffer(received.bytes)).toBe(true);
  expect(received.bytes).toEqual(Buffer.from("héy").subarray(1));
  expect(received.floats).toEqual(new Float64Array([1.5]));
  expect(received.wrong).toBeInstanceOf(RangeError);
  expect(received.wrong.message).toBe("far");
  expect(received.stopped).toBeInstanceOf(DOMException);
  expect(received.stopped.name).toBe("AbortError");
}

test("fork sends structured clones when it is told to, and JSON otherwise", async () => {
  const { child, serialization, answer, end } = echoing(module => module.nodeChildProcess().fork("child.ts", [], { serialization: "advanced", silent: true }));
  expect(serialization).toBe("advanced");
  const messages: unknown[] = [];
  const emitter = child as unknown as { on(name: string, listener: (value: unknown) => void): void; send(value: unknown): boolean };
  emitter.on("message", message => messages.push(message));
  emitter.send(graph());
  await answer();
  expect(messages).toHaveLength(1);
  expectGraph(messages[0] as ReturnType<typeof graph>);
  await end();
  expect(echoing(module => module.nodeChildProcess().fork("child.ts", [], { silent: true })).serialization).toBe("json");
});

test("Bun.spawn sends structured clones unless it is told otherwise, and calls its listener as Bun does", async () => {
  const calls: { receiver: unknown; args: unknown[] }[] = [];
  const disconnects: unknown[][] = [];
  function ipc(this: unknown, ...args: unknown[]) { calls.push({ receiver: this, args }); }
  const { child, serialization, answer, end } = echoing(module => module.spawn({ cmd: ["bun"], ipc, onDisconnect: (...args: unknown[]) => { disconnects.push(args); } }));
  expect(serialization).toBe("advanced");
  const sender = child as unknown as { connected: boolean; send(value: unknown): boolean; disconnect(): void };
  sender.send(graph());
  await answer();
  expect(calls).toHaveLength(1);
  expect(calls[0]!.receiver).toBe(child);
  expect(calls[0]!.args).toHaveLength(3);
  expect(calls[0]!.args[1]).toBe(child);
  expectGraph(calls[0]!.args[0] as ReturnType<typeof graph>);
  sender.disconnect();
  sender.disconnect();
  expect(sender.connected).toBe(false);
  expect(() => sender.send("late")).toThrow("Subprocess.send() can only be used if an IPC channel is open.");
  await end();
  expect(disconnects).toEqual([[true]]);
  expect(echoing(module => module.spawn({ cmd: ["bun"], ipc, serialization: "json" })).serialization).toBe("json");
});

test("what can't be cloned is refused before writing, and the channel goes on", async () => {
  const { child, answer, end } = echoing(module => module.nodeChildProcess().fork("child.ts", [], { serialization: "advanced", silent: true }));
  const emitter = child as unknown as { on(name: string, listener: (value: unknown) => void): void; send(value: unknown): boolean };
  const messages: unknown[] = [];
  emitter.on("message", message => messages.push(message));
  for (const value of [() => 1, { run() {} }, { symbol: Symbol("s") }, Promise.resolve(), [new WeakMap()], new Headers()]) {
    expect(() => emitter.send(value)).toThrow("The object can not be cloned.");
  }
  expect(() => emitter.send(1n)).toThrow('The "message" argument must be one of type string, object, number, or boolean. Received type bigint (1n)');
  expect(() => emitter.send(undefined)).toThrow('The "message" argument must be specified');
  emitter.send(null);
  await answer();
  expect(messages).toEqual([null]);
  await end();
});

test("a child without a channel says that it is closed", async () => {
  const fake = service();
  const { module, pump } = load(fake);
  const child = module.spawn({ cmd: ["bun"] });
  expect(child.connected).toBe(false);
  expect(() => child.send("x")).toThrow("Subprocess.send() can only be used if an IPC channel is open.");
  child.disconnect();
  fake.exit(fake.children.get(child.pid)!, 0);
  await pump();
  expect(fake.open()).toBe(0);
});
