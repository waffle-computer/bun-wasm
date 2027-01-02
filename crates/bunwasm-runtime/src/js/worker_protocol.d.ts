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
  }
  type WorkerNode =
    | ["undefined"] | ["null"] | ["string", string] | ["number", string] | ["boolean", boolean] | ["bigint", string]
    | ["object", [string, number][]] | ["array", number, [string, number][]]
    | ["map", [number, number][]] | ["set", number[]] | ["date", string] | ["regexp", string, string]
    | ["blob", string, string] | ["crypto-key", string] | ["buffer", string, number] | ["view", string, number, number, number]
    | ["node-buffer", number, number, number] | ["shared", number, number]
    | ["wasm-module", number] | ["wasm-memory", number, number]
    | ["error", string, string, string | null, number] | ["exception", string, string, string | null] | ["boxed", number]
    | ["port", Omit<PortSnapshot, "queue" | "pending"> & { pending: [number, PackedGraph][] }, number];
  /** What JSON can't carry, and only the page can hand from one Worker to another (web/src/shared-objects). */
  type SharedObject = SharedArrayBuffer | WebAssembly.Module | WebAssembly.Memory;
  interface WorkerGraph {
    root: number;
    nodes: WorkerNode[];
    /** Those that nodes name by number. They go beside the text of the message, never in it. */
    objects?: readonly SharedObject[];
    /** The root and the nodes as JSON, when a post has made that already. */
    text?: string;
  }
  /** The graph of a message inside another one: which of the outer one's objects are its own. */
  interface PackedGraph { root: number; nodes: WorkerNode[]; packed?: [first: number, count: number]; }
  interface PortTransfer {
    snapshot: PortSnapshot;
    validate(): void;
    commit(): void;
  }
  interface WorkerCodecHooks {
    /** Without it a message can't have shared memory or modules. */
    copyShared?: SharedObjects["copy"];
    /** Shared memory goes as a buffer of its own with the same bytes. */
    copiesShared?: true;
    buffer?: { isBuffer(value: unknown): boolean; from(buffer: ArrayBuffer, offset: number, length: number): Uint8Array };
    isPort(value: unknown): boolean;
    prepare(value: unknown): PortTransfer;
    restore(snapshot: PortSnapshot): unknown;
    activate(value: unknown): void;
  }
  type ObjectLink = import("../../../../web/src/shared-objects/program").ObjectLink;
  type SharedObjects = import("../../../../web/src/shared-objects/program").SharedObjects;
  interface WorkerMessageOptions {
    /** The port that posts it, which can't go along. */
    source?: string;
    /** It goes to another program, so the graph gets its text here. This throws when that is too long. */
    asText?: boolean;
  }
  interface WorkerCodec {
    prepare(value: unknown, transfer?: unknown, options?: WorkerMessageOptions): { graph: WorkerGraph; commit(): void; abort(): void };
    encode(value: unknown, transfer?: unknown, options?: WorkerMessageOptions): WorkerGraph;
    decode(value: unknown): unknown;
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
    procRead(fd: number, capacity?: number, waits?: boolean): Uint8Array | number;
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
    dataUrlText(url: string): string;
    transferArrayBuffers(buffers: ArrayBuffer[]): void;
    isWasmMemoryBuffer?(value: unknown): boolean;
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
  /** One line in the pipe between a worker and its parent. */
  interface WorkerFrame {
    readonly kind: string;
    readonly path?: WorkerRoute;
    readonly body?: Record<string, unknown>;
    /** How many shared objects belong to the graph in it. */
    readonly objects?: number;
    /** In place of `objects`: which of the buffers that the other end has already belong to it. */
    readonly numbers?: readonly number[];
  }
  interface WorkerChannel {
    send(frame: WorkerFrame): void;
    /** Writes all that is queued. With a time in ms it gives up when the pipe takes nothing for so long. */
    drain(patience?: number): void;
    /** What the idle loop sleeps on: the input, plus the output while frames are queued. */
    subscriptions(): Uint8Array;
    pump(receive: (frame: WorkerFrame) => void): boolean;
    /** The next frame alone. Those behind it stay where they are. Null when it isn't complete yet. */
    take(): WorkerFrame | null;
    close(): void;
    readonly pending: boolean;
    /** Whether a frame has begun whose end isn't here. */
    readonly partial: boolean;
    /** Whether the next frame is here and only waits for its shared objects. */
    readonly held: boolean;
    /** Whether that frame is for this port. */
    holds(port: string): boolean;
    readonly ended: boolean;
  }
  /** message_lines.ts */
  interface MessageLines {
    /**
     * How many characters the text of one message can have. Firefox can't quote a much longer string, and the others hold it
     * easily. Whoever sends one checks this. The other end takes what comes.
     */
    readonly LONGEST_TEXT: number;
    /** What the error about a longer one says. */
    readonly TOO_LARGE: string;
    /** A line cut into texts for one write each. No character is cut in two. */
    pieces(line: string): string[];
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
    require(name: "value_codec"): WorkerCodec;
    require(name: "worker_channel"): { open(input: number, output: number, link?: ObjectLink): WorkerChannel };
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
    canPoll(): boolean;
    workerPump?: () => boolean;
    workerError?: (error: unknown) => void;
    workerErrorData?: (error: unknown) => WorkerErrorData;
    workerExit?: (code: number) => void;
    workerEnvChange?: (key: string, value: unknown) => void;
    sharedObjects?: SharedObjects;
    workerEntryUrl?: string;
    mapUncaughtStack?(error: Error): void;
    workerStartup?: { readonly ready: Promise<void>; cancel(): void };
    clonePorts?: (value: unknown, options: unknown) => unknown;
    isMessagePort?: (value: unknown) => boolean;
    isProxy?: (value: unknown) => boolean;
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
    installWorkerSource(source: string, prologue: string, filename?: string, mime?: string): void;
  }
  interface Internal {
    require(name: "web_worker"): { initialize(port: WebParentPort, options: WebWorkerOptions, webMessageEvent: (event: MessageEvent) => MessageEvent, forward: WebParentForwarder): void };
    randomUUID(): string;
    initImportMeta(meta: object, path: string, main: boolean): void;
    runMain(path: string): unknown;
    importModule(path: string, started?: () => void): unknown;
    /** Set in a worker: its code has run up to its first wait. */
    entryStarted?: () => void;
    /** Set in a worker: its code has thrown. Called before the error is reported, as that may end the worker. */
    entryFailed?: () => void;
  }
  interface GuestProcess { emit(event: string, value: unknown): boolean; removeListener(event: string, listener: EventListener): unknown; }
}
interface Blob { _bytes(): Uint8Array; _isLazy(): boolean; }
