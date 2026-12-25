declare namespace BunWasm {
  type WorkerRoute = number[];
  interface PortSnapshot {
    id: string;
    peer: string | null;
    version: number;
    sent: number;
    received: number;
    queue: unknown[];
    pending: [number, WorkerGraph][];
    closing: number | null;
    closed: boolean;
    lane?: PortLane | null;
  }
  /** A channel's shared lane and which of its two rings this end reads. */
  interface LaneBacking { buffer: SharedArrayBuffer; poolIndex: number | null; }
  interface PortLane extends LaneBacking { side: 0 | 1; }
  interface SharedLane {
    reserve(text: string): { commit(): void; abort(): void } | null;
    drain(consume: (text: string) => void): number;
    watch(ready: () => void): () => void;
    close(): void;
    peerClosed(): boolean;
  }
  type WorkerNode =
    | ["undefined"] | ["null"] | ["string", string] | ["number", string] | ["boolean", boolean] | ["bigint", string]
    | ["object", [string, number][]] | ["array", number, [string, number][]]
    | ["map", [number, number][]] | ["set", number[]] | ["date", string] | ["regexp", string, string]
    | ["blob", string, string] | ["crypto-key", string] | ["buffer", string, number] | ["view", string, number, number, number]
    | ["node-buffer", number, number, number] | ["shared", string, number]
    | ["wasm-module", string] | ["wasm-memory", string, number]
    | ["error", string, string, string | null, number] | ["boxed", number]
    | ["port", Omit<PortSnapshot, "queue" | "lane"> & { side?: never; poolIndex?: never }, number] | ["port", Omit<PortSnapshot, "queue" | "lane"> & { side: 0 | 1; poolIndex: number | null }, number, number];
  interface WorkerGraph { root: number; nodes: WorkerNode[]; }
  interface PortTransfer {
    snapshot: PortSnapshot;
    validate(): void;
    /** `toward`: the port this transfer travels to over its channel lane, which holds it until restored. */
    publish?(toward?: string): void;
    beforeCommit?(): void;
    commit(): void;
  }
  interface WorkerCodecHooks {
    sharedObjects?: SharedObjects;
    buffer?: { isBuffer(value: unknown): boolean; from(buffer: ArrayBuffer, offset: number, length: number): Uint8Array };
    isPort(value: unknown): boolean;
    prepare(value: unknown): PortTransfer;
    restore(snapshot: PortSnapshot): unknown;
    activate(value: unknown): void;
  }
  interface SharedReference { readonly id: string; readonly byteLength: number; }
  interface SharedPublication {
    reference(buffer: SharedArrayBuffer): SharedReference;
    referenceWasm?(value: WebAssembly.Module | WebAssembly.Memory): SharedReference;
    publish(): void;
    commit(): void;
    abort(): void;
  }
  interface SharedObjects {
    readonly mailbox?: { drain(consume: (bytes: Uint8Array) => void | boolean): number; close(): void };
    readonly lanes?: { create(): LaneBacking; open(backing: LaneBacking, side: 0 | 1): SharedLane };
    readonly routes?: {
      readonly owner: string;
      readonly enabled: boolean;
      send(command: unknown): boolean;
      retired(id: string): boolean;
      transaction(deliver: () => void, commit: () => void): void;
      tryTransaction(deliver: () => void, commit: () => void): boolean;
      onCredit(ready: () => void): void;
      credit(): void;
    };
    begin(): SharedPublication;
    read(reference: SharedReference): SharedArrayBuffer;
    readWasm?(reference: SharedReference): WebAssembly.Module | WebAssembly.Memory;
    wait(references: readonly SharedReference[], ready: () => void): (() => void) | null;
  }
  interface WorkerCodec {
    prepare(value: unknown, transfer?: unknown, forbidden?: readonly string[]): { graph: WorkerGraph; commit(deliver?: () => void, toward?: string): void; abort(): void };
    encode(value: unknown, transfer?: unknown, forbidden?: readonly string[]): WorkerGraph;
    decode(value: unknown): unknown;
    wait(value: unknown, ready: () => void): (() => void) | null;
  }
  interface WorkerErrorData { graph: WorkerGraph; code: unknown; }
  interface WorkerLimits {
    maxOldGenerationSizeMb?: number;
    maxYoungGenerationSizeMb?: number;
    codeRangeSizeMb?: number;
    stackSizeMb?: number;
  }
  interface GuestProcess {
    env: Record<string, string | undefined>;
    argv: string[];
    execArgv: string[];
    execPath: string;
    exitCode?: number;
    noDeprecation?: boolean;
    readonly pid: number;
    cwd(): string;
    exit(code?: number): never;
    kill(pid: number, signal?: string | number): boolean;
    on(event: string, callback: EventListener): unknown;
    off(event: string, callback: EventListener): unknown;
  }
  interface Native {
    processIdentity(): [pid: number, parentPid: number];
    /** The user and the group that this program runs as. */
    userIdentity(): [uid: number, gid: number];
    /** As `uname` gives them. */
    kernelVersion(): [release: string, version: string];
    /** Sets the permissions that new files don't get, or only reads them. Answers the ones before. */
    umask(mask?: number): number;
    sharedObjects?: SharedObjects;
    /** The heap size the collection measured, where the engine keeps one apart from memoryUsage. */
    gc(): number | undefined;
    hostRead(handle: number, capacity?: number): Uint8Array | number;
    hostWrite(handle: number, bytes: Uint8Array): number;
    hostClose(handle: number): number;
    /** What to wait for (poll.ts) before a handle has bytes, a client or an answer, or room for bytes with `writes`. */
    hostWants(handle: number, writes: boolean): Uint8Array;
    /** Why `handle` failed, or with 0 the last call without one: `{ name, message, code, ... }` as JSON. */
    hostError(handle: number): string;
    cwd(): string;
    /** Node-style stat record; throws a system error (code ENOENT, ...). */
    stat(path: string, lstat: boolean): { mode: number };
    now(): number;
    // Processes, descriptors and signals (process_natives.rs). A result below zero is a negated
    // error number, with WASI's numbers (-6 EAGAIN).
    /** Whether `path` is a file that this process may run. */
    procCanRun(path: string): boolean;
    /** The new process's ID. `search` is the PATH for a name without a slash. A child gets
     * `descriptors[n]` as its descriptor `n`, and null leads to nothing. A detached one has a session of its own. */
    procSpawn(file: string, search: string | undefined, argv: readonly string[], env: readonly string[], cwd: string,
      descriptors: readonly (number | null)[], detached: boolean): number;
    /** The end that this process keeps never waits: the one to write to with `keepWrite`, else the other one. */
    procPipe(keepWrite: boolean): [read: number, write: number] | number;
    /** Takes a descriptor over that came from the parent: it never waits, and no child gets it. */
    procAdopt(fd: number): number;
    procClose(fd: number): number;
    /** Bytes, or 0 at end of file. */
    procRead(fd: number, capacity?: number): Uint8Array | number;
    procWrite(fd: number, bytes: Uint8Array): number;
    /** As `procWrite`, with its result kept under this attempt (`fd` and `token`) for `procWriteResult`. `token` is never reused by this guest. */
    procWriteOnce(fd: number, bytes: Uint8Array, token: number): number;
    /** A native: the result of that same attempt, its token as two 32-bit words, or -(2 ** 63) when it never ran. */
    procWriteResult(fd: number, tokenHigh: number, tokenLow: number): number;
    /** How a child ended, once: 0 and its status, or 1 and the signal. -6 while it runs. */
    procWait(pid: number): [kind: number, code: number] | number;
    /** A negative `pid` means a process group. */
    procKill(pid: number, signal: number): number;
    /** Waits until one of `subscriptions` (poll.ts) is ready, a handled signal comes, or the time is over. 1 when one is ready. */
    procPoll(subscriptions: Uint8Array, timeoutMs: number): number;
    utf8Decode(bytes: Uint8Array): string;
    base64Encode(bytes: Uint8Array, url: boolean): string;
    base64Decode(value: string): Uint8Array<ArrayBuffer>;
    transferArrayBuffers(buffers: ArrayBuffer[]): void;
    isWasmMemoryBuffer?(value: unknown): boolean;
    isWasmCapability?(value: unknown): boolean;
  }
  /** `subscriptions` lists what the waiter waits for (poll.ts), so that an idle loop can sleep. A waiter
   * without it goes on when this program does something. */
  interface IoWaiter {
    ref: boolean;
    step(): boolean | "progress";
    fail(error: unknown): void;
    cancel?(): void;
    subscriptions?(): Uint8Array;
    /** Filesystem watches, stepped before the other waiters in each pump (see net.js pumpIo). */
    watch?: boolean;
    /** Keep this waiter registered after a failed step. */
    permanent?: boolean;
  }
  /** The frame a resource's own callbacks run in, captured when it starts (resource_frame.ts). */
  interface ResourceFrame {
    /** Calls `callback` in the resource's frame; once released, calls nothing and returns undefined. */
    run<This, Args extends readonly unknown[], R>(callback: (this: This, ...args: Args) => R, receiver: This, args: Args): R | undefined;
    /** Runs the waiter's own step and fail in the frame, on the same waiter object. Once released,
     * step reports done without running, and fail runs only for a step that threw before then. */
    bind<W extends IoWaiter>(waiter: W): W;
    /** Drops the frame. Idempotent; a dispatch already running keeps its frame until it returns. */
    release(): void;
  }
  /** What `procPoll` can wait for. Lists of them are put together with `concatBytes`. */
  interface Poll {
    readable(fd: number): Uint8Array;
    writable(fd: number): Uint8Array;
    childExit(pid: number): Uint8Array;
    readonly nothing: Uint8Array;
    readonly FOREVER: number;
  }
  interface NetWaiterModule {
    addWaiter<W extends IoWaiter>(waiter: W): W;
    removeWaiter(waiter: IoWaiter): void;
    cancelIoWaiters(): void;
    hostError(handle: number, fallback: string): Error;
  }
  interface WorkerChannel {
    send(frame: unknown): void;
    drain(): void;
    /** What the idle loop sleeps on: the input, plus the output while frames are queued. */
    subscriptions(): Uint8Array;
    pump(receive: (frame: unknown) => void): boolean;
    close(): void;
    readonly pending: boolean;
    readonly ended: boolean;
  }
  /** message_lines.ts */
  interface MessageLines {
    open(): {
      add(bytes: Uint8Array): void;
      /** The next whole line without its end, or null until more arrives. */
      next(): string | null;
      clear(): void;
      /** How many characters no `next` has answered yet. */
      readonly waiting: number;
    };
  }
  interface Internal {
    /** `process.pid` and `process.ppid` of now. A Worker has those of the program that it is a thread of. */
    programIdentity(): [pid: number, parentPid: number];
    require(name: "process"): GuestProcess;
    require(name: "worker_codec"): { create(hooks: WorkerCodecHooks): WorkerCodec };
    require(name: "worker_channel"): { open(input: number, output: number): WorkerChannel };
    require(name: "worker_threads"): { isMainThread: boolean; initialize(): void; Worker: new(filename: unknown, options?: unknown) => ThreadWorker };
    require(name: "net"): NetWaiterModule;
    require(name: "io_pump"): { stepAll(waiters: Set<IoWaiter>): boolean };
    require(name: "poll"): Poll;
    require(name: "message_lines"): MessageLines;
    markIoDirty?(): void;
    ioBeginPump?(force?: boolean): boolean;
    ioEndPump?(progressed: boolean): void;
    removeIoWaiter(waiter: IoWaiter): void;
    cancelIoWaiters(): void;
    require(name: "node_url"): { fileURLToPath(url: URL): string };
    addIoWaiter<W extends IoWaiter>(waiter: W): W;
    require(name: "resource_frame"): { capture(): ResourceFrame };
    workerPump?: () => boolean;
    workerError?: (error: unknown) => void;
    workerErrorData?: (error: unknown) => WorkerErrorData;
    workerExit?: (code: number) => void;
    workerEnvChange?: (key: string, value: unknown) => void;
    sharedObjects?: SharedObjects;
    workerStartup?: { readonly ready: Promise<void>; cancel(): void };
    clonePorts?: (value: unknown, options: unknown) => unknown;
    isMessagePort?: (value: unknown) => boolean;
    isProxy?: (value: unknown) => boolean;
    isWasmMemoryBuffer?: (value: unknown) => boolean;
    isWasmCapability?: (value: unknown) => boolean;
  }
}
interface ArrayBuffer {
  transfer(length?: number): ArrayBuffer;
  readonly resizable: boolean;
  readonly maxByteLength: number;
}
interface ArrayBufferConstructor {
  new(length: number, options?: { maxByteLength?: number }): ArrayBuffer;
}
declare namespace BunWasm {
  interface WorkerChild {
    pid: number;
    readonly signalCode: string | number | null;
    stdin: { write(chunk: unknown): unknown; end(): void } | null;
    stdout: ReadableStream<Uint8Array>;
    stderr: ReadableStream<Uint8Array>;
    exited: Promise<number>;
    kill(signal: string | number): void;
    ref(): unknown;
    unref(): unknown;
    _finishWorker(): void;
    _abortWorker(): void;
    /** Parent descriptors: `input` is read for frames from the worker, `output` is written to it. */
    _workerChannel: { input: number; output: number };
  }
  interface Internal {
    builtin(name: "node:module"): { createRequire(path: string): (specifier: string) => unknown };
    require(name: "spawn"): {
      spawn(argv: string[], options: Record<string, unknown>): WorkerChild;
      spawnWorker(argv: string[], options: Record<string, unknown>): WorkerChild;
      which(command: string, options?: { PATH?: string; cwd?: string }): string | null;
    };
    require(name: "worker_stdio"): {
      readable(source: ReadableStream<Uint8Array>): { stream: WorkerReadable; drained: Promise<void> };
      writable(sink: { write(chunk: unknown): unknown; end(): void }): WorkerWritable;
    };
  }
  interface GuestProcess {
    stdout: { write(chunk: unknown): unknown };
    stderr: { write(chunk: unknown): unknown };
  }
}

declare namespace BunWasm {
  interface WebWorkerOptions { name: string; preload: string[]; }
  type WebParentForwarder = (type: "message" | "messageerror", listener: EventListener) => void;
  interface WebParentPort extends NodeEmitter, EventTarget {
    start(): void;
    postMessage(value: unknown, transfer?: unknown): void;
  }
  interface ThreadWorker extends NodeEmitter {
    readonly threadId: number;
    postMessage(value: unknown, transfer?: unknown): void;
    ref(): unknown;
    unref(): unknown;
    terminate(): Promise<number | undefined>;
  }
  interface Native {
    resolve(specifier: string, from: string, require: boolean): string;
    workerSource(source: string, path: string): string;
  }
  interface Internal {
    require(name: "web_worker"): { initialize(port: WebParentPort, options: WebWorkerOptions, webMessageEvent: (event: MessageEvent) => MessageEvent, forward: WebParentForwarder): void };
    randomUUID(): string;
    initImportMeta(meta: object, path: string, main: boolean): void;
    runMain(path: string): unknown;
    importModule(path: string): unknown;
  }
  interface GuestProcess { emit(event: string, value: unknown): boolean; removeListener(event: string, listener: EventListener): unknown; }
}
interface Blob { _bytes(): Uint8Array; _isLazy(): boolean; }
