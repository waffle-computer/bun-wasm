// Child processes over the natives of process_natives.rs: `procPipe`, `procSpawn`, nonblocking
// `procRead`/`procWrite`, `procWait`, `procKill` and `procPoll`.
(function (internal: BunWasm.Internal) {
  "use strict";
  const { Boolean } = internal.primordials;
  const native = internal.native;
  const { Buffer } = internal.require("buffer");
  const frames = internal.require("resource_frame");
  // Natives answer with a negated WASI errno.
  const AGAIN = -6;
  const poll = internal.require("poll");
  // What procWait says about a child.
  const EXITED = 0;
  const SIGNALED = 1;
  const SIGKILL = 9;
  const signals: Record<string, number> = {
    SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGILL: 4, SIGTRAP: 5, SIGABRT: 6, SIGIOT: 6,
    SIGBUS: 7, SIGFPE: 8, SIGKILL: 9, SIGUSR1: 10, SIGSEGV: 11, SIGUSR2: 12,
    SIGPIPE: 13, SIGALRM: 14, SIGTERM: 15, SIGSTKFLT: 16, SIGCHLD: 17, SIGCONT: 18,
    SIGSTOP: 19, SIGTSTP: 20, SIGTTIN: 21, SIGTTOU: 22, SIGURG: 23, SIGXCPU: 24,
    SIGXFSZ: 25, SIGVTALRM: 26, SIGPROF: 27, SIGWINCH: 28, SIGIO: 29, SIGPOLL: 29,
    SIGPWR: 30, SIGSYS: 31,
  };
  const errnoNames: Record<number, string> = {
    1: "E2BIG", 2: "EACCES", 6: "EAGAIN", 8: "EBADF", 12: "ECHILD", 21: "EFAULT", 27: "EINTR", 28: "EINVAL", 29: "EIO", 32: "ELOOP",
    33: "EMFILE", 37: "ENAMETOOLONG", 44: "ENOENT", 45: "ENOEXEC", 48: "ENOMEM", 52: "ENOSYS", 54: "ENOTDIR", 58: "ENOTSUP", 63: "EPERM", 64: "EPIPE", 71: "ESRCH", 74: "ETXTBSY", 76: "ENOTCAPABLE",
  };
  const nodeErrnos: Record<string, number> = {
    EPERM: -1, ENOENT: -2, ESRCH: -3, EINTR: -4, EIO: -5, E2BIG: -7, ENOEXEC: -8, EBADF: -9, ECHILD: -10, EAGAIN: -11,
    ENOMEM: -12, EACCES: -13, EFAULT: -14, EINVAL: -22, EMFILE: -24, EPIPE: -32, ENOSYS: -38, ENOTDIR: -20, ENOTSUP: -95,
    ETXTBSY: -26, ENAMETOOLONG: -36, ELOOP: -40,
  };
  const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024;
  const DEFAULT_PATH = "/bin:/usr/bin";

  type StdioMode = "pipe" | "inherit" | "ignore";
  interface Exit { kind: number; code: number }
  interface SpawnOptions {
    cmd?: unknown;
    cwd?: string | URL;
    env?: Record<string, unknown>;
    stdio?: unknown;
    stdin?: unknown;
    stdout?: unknown;
    stderr?: unknown;
    ipc?: unknown;
    onDisconnect?: unknown;
    serialization?: unknown;
    signal?: AbortSignal;
    killSignal?: string | number;
    timeout?: number;
    maxBuffer?: number | string;
    onExit?: unknown;
    /** How the channel that `node:child_process` asks for writes its messages. */
    _ipc?: BunWasm.IpcSerialization;
    _ipcTarget?: BunWasm.NodeEmitter;
    [key: string]: unknown;
  }
  interface SpawnMeta {
    argv: string[];
    cwd: string;
    env: Record<string, string>;
    stdin: StdioMode;
    stdout: StdioMode;
    stderr: StdioMode;
  }
  type Input = { data: Uint8Array } | { stream: AsyncIterable<unknown> } | null;
  type Listener = (...values: unknown[]) => unknown;
  /** The functions among the options of `Bun.spawn`, read once before the child starts. */
  interface Listeners { ipc?: Listener; onDisconnect?: Listener; onExit?: Listener }
  interface Spec { meta: SpawnMeta; options: SpawnOptions; input: Input; listeners: Listeners }
  interface Started extends Spec {
    pid: number;
    detached: boolean;
    /** The first successful wait collects the child, so every observer shares its outcome. */
    outcome: Exit | null;
    /** Parent ends, -1 when absent. Outputs are stdout then stderr. */
    stdinFd: number;
    outputFds: number[];
    worker: BunWasm.IpcDescriptors | null;
    ipc: BunWasm.IpcEnds | null;
  }
  type SinkCallback = (error?: unknown) => void;
  interface Sink {
    write(chunk: unknown, callback?: SinkCallback): number;
    flush(): boolean;
    destroy(error?: unknown): void;
    end(chunk?: unknown, callback?: SinkCallback): void;
    watch(): Uint8Array;
    readonly closed: boolean;
    ref(): Sink;
    unref(): Sink;
  }
  interface OutputState {
    fd: number;
    ready(): boolean;
    end(): void;
    error(error: unknown): void;
    consume(chunk: Uint8Array): void;
  }
  type Pipe = ReadableStream<Uint8Array> & { text(): Promise<string>; bytes(): Promise<Uint8Array>; arrayBuffer(): Promise<ArrayBuffer>; json(): Promise<unknown> };
  interface Child {
    pid: number;
    stdin: Sink | null;
    stdout: Pipe | null;
    stderr: Pipe | null;
    exited: Promise<number>;
    exitCode: number | null;
    signalCode: string | number | null;
    killed: boolean;
    exitedDueToTimeout: boolean;
    exitedDueToMaxBuffer: boolean;
    kill(signal?: string | number): void;
    ref(): Child;
    unref(): Child;
    resourceUsage(): undefined;
    [Symbol.asyncDispose](): Promise<void>;
    send?: BunWasm.ChildIpc["send"];
    disconnect?: () => void;
    _finishWorker?: () => void;
    _abortWorker?: () => void;
    _workerChannel?: { input: number; output: number };
  }
  const web = internal.web as unknown as {
    ReadableStream: new(source: UnderlyingDefaultSource<Uint8Array>) => ReadableStream<Uint8Array>;
  };

  function unsupported(message: string) {
    return Object.assign(new Error(`${message} is not supported in bun-wasm`), { code: "ERR_NOT_SUPPORTED_IN_WASM" });
  }

  // A negative answer becomes the Node error for its errno.
  function processError(result: number, syscall: string, path?: string) {
    const code = errnoNames[-result] || `E${-result}`;
    const error: Error & { code: string; errno?: number; syscall: string; path?: string } = Object.assign(
      new Error(path === undefined ? `${syscall} ${code}` : `${syscall} ${path} ${code}`),
      { code, errno: nodeErrnos[code], syscall });
    if (path !== undefined) error.path = path;
    // WebKit stacks contain only frames; stack-only consumers still need the refusal reason.
    const header = `${error.name}: ${error.message}`;
    const stack = error.stack;
    if (!stack) error.stack = header;
    else if (stack !== header && !stack.startsWith(`${header}\n`)) error.stack = `${header}\n${stack}`;
    return error;
  }

  function signalNumber(signal: string | number = "SIGTERM") {
    const number = typeof signal === "number" ? signal : signals[String(signal).toUpperCase()];
    if (!Number.isInteger(number) || number < 0 || number > 64) throw new TypeError(`Unknown signal: ${signal}`);
    return number;
  }

  function signalName(number: number) {
    return Object.keys(signals).find((name) => signals[name] === number) || number;
  }

  function bytes(value: unknown): Uint8Array {
    if (typeof value === "string") return Buffer.from(value);
    if (value && typeof (value as { _bytes?: unknown })._bytes === "function") return (value as { _bytes(): Uint8Array })._bytes();
    return internal.toUint8(value as ArrayBufferView);
  }

  function stdioMode(value: unknown, fd: number, fallback: StdioMode): StdioMode {
    if (value === undefined) return fallback;
    if (value === null || value === "ignore") return "ignore";
    if (value === fd || value === "inherit") return "inherit";
    if (value === "pipe") return "pipe";
    if (fd === 0 && (typeof value !== "string" || value !== "ipc")) return "pipe";
    throw unsupported(`stdio redirection ${String(value)}`);
  }

  function validateCommandLength(cmd: unknown) {
    const argv = Array.isArray(cmd) ? cmd : cmd && (cmd as { cmd?: unknown[] }).cmd;
    if (Array.isArray(argv) && argv.length > 0xfffffffd) throw new TypeError("cmd array is too large");
  }

  function optionalListener(options: SpawnOptions, name: "onDisconnect" | "onExit"): Listener | undefined {
    const value = options[name];
    if (value === undefined || value === null || value === "") return undefined;
    if (typeof value === "function") return value as Listener;
    throw Object.assign(new TypeError(`${name} must be a function or undefined`), { code: "ERR_INVALID_ARG_TYPE" });
  }

  function listenersOf(options: SpawnOptions): Listeners {
    const { ipc } = options;
    return { ipc: typeof ipc === "function" ? ipc as Listener : undefined, onDisconnect: optionalListener(options, "onDisconnect"), onExit: optionalListener(options, "onExit") };
  }

  function normalize(cmd: unknown, options: SpawnOptions | undefined, sync: boolean): Spec {
    if (!Array.isArray(cmd)) {
      options = (cmd || {}) as SpawnOptions;
      cmd = options.cmd;
    }
    options = options || {};
    if (!Array.isArray(cmd) || !cmd.length) throw new TypeError("cmd must be a non-empty array");
    validateCommandLength(cmd);
    const listeners = listenersOf(options);
    if (sync && options._ipc) throw unsupported("Synchronous child process IPC");
    const argv = internal.require("package_scripts").spawnArguments(cmd.map(String), options.cwd);
    if (argv.some((arg) => arg.includes("\0"))) throw new TypeError("Command arguments cannot contain null bytes");
    const proc = process as unknown as BunWasm.GuestProcess;
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(options.env || proc.env)) if (value !== undefined) env[key] = String(value);
    const io = options.stdio;
    const input = Array.isArray(io) ? io[0] : options.stdin;
    const output = Array.isArray(io) ? io[1] : options.stdout;
    const error = Array.isArray(io) ? io[2] : options.stderr;
    const requestedCwd = options.cwd instanceof URL ? decodeURIComponent(options.cwd.pathname) : String(options.cwd || native.cwd());
    const cwd = internal.require("path").resolve(native.cwd(), requestedCwd);
    const meta: SpawnMeta = { argv, cwd, env,
      stdin: stdioMode(input, 0, "ignore"),
      stdout: stdioMode(output, 1, "pipe"),
      stderr: stdioMode(error, 2, sync ? "pipe" : "inherit") };
    return { meta, options, listeners, input: prepareInput(input, sync) };
  }

  /** The file that a spawn of `command` runs: names with a slash bypass PATH, and an empty entry means `cwd`. */
  function which(command: string, options: { PATH?: string; cwd?: string } = {}): string | null {
    if (typeof command !== "string" || command.includes("\0")) throw new TypeError("command must be a string without null bytes");
    if (!command) return null;
    const proc = process as unknown as BunWasm.GuestProcess;
    const { resolve } = internal.require("path");
    const cwd = resolve(native.cwd(), options.cwd ?? native.cwd());
    const directories = command.includes("/") ? [""] : String(options.PATH ?? proc.env.PATH ?? DEFAULT_PATH).split(":");
    // The name is not made shorter before the look: `..` after a missing directory leads nowhere.
    const below = (directory: string) => {
      if (!directory) return cwd;
      return directory.startsWith("/") ? directory : `${cwd}/${directory}`;
    };
    const found = directories.map((directory) => command.startsWith("/") ? command : `${below(directory)}/${command}`).find((path) => native.procCanRun(path));
    return found === undefined ? null : resolve(found);
  }

  /** How the channel of a child writes its messages, or null for a child without one. */
  function channelSerialization({ options, listeners }: Spec, sync: boolean): BunWasm.IpcSerialization | null {
    if (options._ipc) return options._ipc;
    // `Bun.spawnSync` ignores `ipc`, as in Bun.
    if (sync || !listeners.ipc) return null;
    return internal.require("child_ipc").bunSerialization(options.serialization);
  }

  // Every descriptor the call creates is released again if the spawn fails. Child ends are
  // closed here once the child has its own, so the child sees EOF or EPIPE as soon as the last
  // parent copy goes.
  function start(cmd: unknown, options: SpawnOptions | undefined, sync: boolean, isWorker = false): Started {
    const spec = normalize(cmd, options, sync);
    if (spec.options.signal && spec.options.signal.aborted) throw spec.options.signal.reason;
    if (spec.options.killSignal !== undefined) signalNumber(spec.options.killSignal);
    const serialization = channelSerialization(spec, sync);
    const held = new Set<number>();
    const release = (fd: number) => { if (held.delete(fd)) native.procClose(fd); };
    const pipe = (keepWrite: boolean): [number, number] => {
      const ends = native.procPipe(keepWrite);
      if (typeof ends === "number") throw processError(ends, "pipe");
      held.add(ends[0]).add(ends[1]);
      return ends;
    };
    // What the child gets as descriptor 0, 1, 2, ...; null leads to /dev/null.
    const descriptors: (number | null)[] = [];
    const childEnds: number[] = [];
    const hand = (fd: number): number => {
      childEnds.push(fd);
      return descriptors.push(fd) - 1;
    };
    const { argv, cwd, stdin, stdout, stderr } = spec.meta;
    const env = Object.entries(spec.meta.env).map(([key, value]) => `${key}=${value}`);
    /** A pair of pipes. The child learns its descriptors from the variable `name`, with what is in `more`. */
    const channel = (name: string, more = {}): BunWasm.IpcDescriptors => {
      const toChild = pipe(true);
      const fromChild = pipe(false);
      env.push(`${name}=${JSON.stringify({ input: hand(toChild[0]), output: hand(fromChild[1]), ...more })}`);
      return { input: fromChild[0], output: toChild[1] };
    };
    try {
      let stdinFd = -1;
      const outputFds = [-1, -1];
      for (const [fd, mode] of [stdin, stdout, stderr].entries()) {
        if (mode !== "pipe") {
          descriptors.push(mode === "inherit" ? fd : null);
          continue;
        }
        const [read, write] = pipe(fd === 0);
        hand(fd === 0 ? read : write);
        if (fd === 0) stdinFd = write;
        else outputFds[fd - 1] = read;
      }
      const worker = isWorker ? channel("BUNWASM_WORKER_CONTROL", { program: internal.programIdentity() }) : null;
      const ipc = serialization ? { ...channel("BUNWASM_IPC_CHANNEL", { serialization }), serialization } : null;
      const detached = Boolean(spec.options.detached);
      const pid = native.procSpawn(argv[0], spec.meta.env.PATH, argv, env, cwd, descriptors, detached);
      if (pid < 0) throw processError(pid, "spawn", argv[0]);
      for (const fd of childEnds) release(fd);
      return Object.assign(spec, { pid, detached, outcome: null, stdinFd, outputFds, worker, ipc });
    } catch (error) {
      for (const fd of Array.from(held)) release(fd);
      throw error;
    }
  }

  function waitChild(child: Started): Exit | null {
    if (child.outcome) return child.outcome;
    const result = native.procWait(child.pid);
    if (result === AGAIN) return null;
    if (typeof result === "number") throw processError(result, "wait");
    return child.outcome = { kind: result[0], code: result[1] };
  }

  /** Children that this process has ended, and whose end nobody has seen yet. */
  const uncollected = new Set<Started>();
  function awaitEnd(child: Started) {
    while (!child.outcome && native.procWait(child.pid) === AGAIN) native.procPoll(poll.childExit(child.pid), poll.FOREVER);
  }
  internal.collectWorkerChildren = () => {
    for (const child of uncollected) awaitEnd(child);
    uncollected.clear();
  };

  /** Collects a child that nobody waits for any more, without keeping the event loop alive. */
  function collectLater(child: Started) {
    uncollected.add(child);
    internal.addIoWaiter({
      ref: false,
      step: () => waitChild(child) !== null && uncollected.delete(child),
      fail() {},
      subscriptions: () => poll.childExit(child.pid),
    });
  }

  /** A detached child leads a process group of its own, which ends with it. */
  function terminate(child: Started) {
    native.procKill(child.detached ? -child.pid : child.pid, SIGKILL);
  }

  // Bounded steps let the synchronous path drain all pipes while stdin is written.
  function readPipe(state: OutputState, consume: (chunk: Uint8Array) => void): boolean {
    if (state.fd < 0 || !state.ready()) return false;
    const chunk = native.procRead(state.fd, 65536);
    if (chunk === AGAIN) return false;
    if (typeof chunk !== "number") {
      consume(Buffer.from(chunk));
      return true;
    }
    const fd = state.fd;
    state.fd = -1;
    native.procClose(fd);
    if (chunk < 0) throw processError(chunk, "read");
    state.end();
    return true;
  }

  function writer(fd: number): Sink {
    const queue: { data: Uint8Array; callback?: SinkCallback }[] = [];
    let closing = false;
    let endCallback: SinkCallback | undefined;
    let closed = fd < 0;
    function complete(callback: SinkCallback | undefined, error?: unknown) {
      if (callback) callback(error);
    }
    function fail(error: unknown) {
      const pending = queue.splice(0);
      for (const item of pending) complete(item.callback, error);
      const callback = endCallback;
      endCallback = undefined;
      complete(callback, error);
    }
    function close() {
      if (closed) return;
      native.procClose(fd);
      closed = true;
    }
    /** Answers whether it has told anybody that something is written. */
    function flush() {
      if (closed) return false;
      let told = false;
      while (queue.length) {
        const item = queue[0]!;
        const count = native.procWrite(fd, item.data);
        if (count === AGAIN || count === 0) return told;
        if (count < 0) {
          // A write to a pipe nobody reads fails like Node's stream write.
          const error = -count === 64
            ? Object.assign(new Error("write EPIPE"), { code: "EPIPE", errno: -32, syscall: "write" })
            : processError(count, "write");
          fail(error);
          close();
          throw error;
        }
        if (count === item.data.length) {
          queue.shift();
          complete(item.callback);
          told = true;
        } else {
          item.data = item.data.subarray(count);
          return told;
        }
      }
      if (closing) {
        close();
        const callback = endCallback;
        endCallback = undefined;
        complete(callback);
        told = true;
      }
      return told;
    }
    const sink: Sink = {
      write(chunk, callback) {
        if (closed || closing) {
          const error = Object.assign(new Error("write after end"), { code: "EPIPE", errno: -32, syscall: "write" });
          complete(callback, error);
          throw error;
        }
        const data = bytes(chunk);
        if (data.length) queue.push({ data: data.slice(), callback });
        else complete(callback);
        internal.markIoDirty?.();
        flush();
        return data.length;
      },
      flush,
      destroy(error) {
        if (closed) return;
        close();
        fail(error);
      },
      end(chunk, callback) {
        if (chunk !== undefined) {
          try { sink.write(chunk); }
          catch (error) { complete(callback, error); throw error; }
        }
        if (callback) endCallback = callback;
        closing = true;
        flush();
      },
      // Queued bytes wait for the pipe to drain.
      watch() { return !closed && queue.length ? poll.writable(fd) : poll.nothing; },
      get closed() { return closed; },
      ref() { return sink; },
      unref() { return sink; },
    };
    return sink;
  }

  // Conversion can invoke caller code. Complete it before reserving descriptors or launching.
  function prepareInput(input: unknown, sync: boolean): Input {
    if (input === undefined || input === null || input === "pipe" || input === "inherit" || input === "ignore" || input === 0) return null;
    if (typeof (input as { getReader?: unknown }).getReader === "function") {
      if (sync) throw unsupported("Synchronous streaming stdin");
      return { stream: input as AsyncIterable<unknown> };
    }
    return { data: bytes(input).slice() };
  }

  function initialInput(input: Input, sink: Sink) {
    if (!input) return;
    if ("stream" in input) {
      (async () => { for await (const chunk of input.stream) sink.write(chunk); sink.end(); })().catch(() => sink.destroy());
      return;
    }
    sink.end(input.data);
  }

  // A child may stop reading stdin and still produce output or exit successfully.
  function supplyInput(sink: Sink, action: () => void) {
    try { action(); } catch (error) {
      if ((error as { code?: string }).code !== "EPIPE") throw error;
      sink.destroy();
    }
  }

  const workerChildren = new Map<Child, Started>();
  let workersFinalized = false;
  internal.finalizeWorkerChildren = function finalizeWorkerChildren() {
    if (workersFinalized) return;
    workersFinalized = true;
    const errors: unknown[] = [];
    for (const [child, started] of workerChildren) {
      workerChildren.delete(child);
      uncollected.add(started);
      try { child.kill(SIGKILL); } catch (error) { errors.push(error); }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "Worker exit cleanup failed");
  };
  function trackWorkerChild(child: Child, started: Started) {
    if (workersFinalized) {
      child.kill(SIGKILL);
      return;
    }
    workerChildren.set(child, started);
  }

  function spawn(cmd: unknown, options?: SpawnOptions): Child {
    return run(cmd, options);
  }

  /** Internal only: public Bun.spawn and node:child_process options cannot reach this. */
  function spawnWorker(cmd: unknown, options: SpawnOptions): Child {
    return run(cmd, options, true);
  }

  function run(cmd: unknown, options?: SpawnOptions, isWorker = false): Child {
    const spec = start(cmd, options, false, isWorker);
    // onExit runs in the frame current at spawn(); the exited Promise, output streams and stdin
    // callbacks keep their own frames.
    const frame = frames.capture();
    internal.require("net");
    const sink = writer(spec.stdinFd);
    const outputs: (Pipe | null)[] = [];
    const maxBuffer = spec.options.maxBuffer === undefined ? DEFAULT_MAX_BUFFER : Number(spec.options.maxBuffer);
    async function capture(stream: ReadableStream<Uint8Array>): Promise<Uint8Array<ArrayBuffer>> {
      const reader = stream.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const result = await reader.read();
        if (result.done) break;
        const chunk = result.value;
        chunks.push(chunk);
        size += chunk.length;
        if (size <= maxBuffer) continue;
        child.exitedDueToMaxBuffer = true;
        child.kill(spec.options.killSignal);
        await reader.cancel();
        break;
      }
      return internal.concatBytes(chunks);
    }
    let closed = false;
    let settled = false;
    let referenced = true;
    let registered = false;
    const waiter: BunWasm.IoWaiter = { step, fail, subscriptions, ref: true };
    const states = spec.outputFds.map((fd): OutputState => {
      let requested = fd >= 0;
      const state: OutputState = { fd, ready: () => !cancelled && requested, end() {}, error() {}, consume() {} };
      let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
      let wake: (() => void) | null = null;
      let cancelled = false;
      let ended = false;
      const notify = () => { if (wake) wake(); wake = null; };
      const wakeIo = () => {
        if (!registered) return;
        refreshRef();
        internal.markIoDirty?.();
        const host = native as unknown as { wake?: (timeout: number) => void };
        host.wake?.(0);
      };
      const stream = fd >= 0 ? new web.ReadableStream({
        start(c) { controller = c; },
        pull() {
          requested = true;
          wakeIo();
          if (state.fd >= 0) return new Promise<void>((resolve) => { wake = resolve; });
        },
        cancel() {
          cancelled = true;
          requested = false;
          if (state.fd >= 0) native.procClose(state.fd);
          state.fd = -1;
          notify();
          wakeIo();
        },
      }) : null;
      state.end = () => { requested = false; if (controller && !cancelled && !ended) controller.close(); ended = true; notify(); };
      state.error = (error) => { requested = false; if (controller && !cancelled && !ended) controller.error(error); ended = true; notify(); };
      state.consume = (chunk) => {
        if (cancelled) return;
        requested = false;
        controller?.enqueue(chunk);
        notify();
      };
      outputs.push(stream && Object.assign(stream, {
        text: () => capture(stream).then((data) => new TextDecoder().decode(data)),
        bytes: () => capture(stream),
        arrayBuffer: () => capture(stream).then((data) => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)),
        json: () => capture(stream).then((data) => JSON.parse(new TextDecoder().decode(data))),
      }));
      return state;
    });
    let resolveExit!: (code: number) => void;
    let rejectExit!: (error: unknown) => void;
    let timer: { unref(): unknown } | undefined;
    let abort: (() => void) | undefined;
    const exited = new Promise<number>((resolve, reject) => { resolveExit = resolve; rejectExit = reject; });
    const child: Child = {
      pid: spec.pid, stdin: spec.stdinFd >= 0 ? sink : null, stdout: outputs[0], stderr: outputs[1],
      exited, exitCode: null, signalCode: null, killed: false,
      exitedDueToTimeout: false, exitedDueToMaxBuffer: false,
      kill(signal) {
        if (settled) return;
        const number = signalNumber(signal);
        if (waitChild(spec)) return;
        // Signal 0 only asks whether the child is still alive.
        if (!number) return;
        const status = native.procKill(spec.pid, number);
        if (status < 0) {
          if (waitChild(spec)) return;
          throw processError(status, "kill");
        }
        child.killed = true;
        // Requests do not classify completion; even SIGKILL may lose to an already selected exit.
      },
      ref() { return setReferenced(true); },
      unref() { return setReferenced(false); },
      resourceUsage() { return undefined; },
      async [Symbol.asyncDispose]() { if (!settled) child.kill(); await exited; },
    };
    const ipc = openIpc(spec, child);
    function setReferenced(value: boolean) {
      referenced = value;
      ipc?.followChild(value);
      refreshRef();
      return child;
    }
    function clearExitHooks() {
      if (timer) internal.realTimers.clearTimeout(timer);
      if (abort) spec.options.signal!.removeEventListener("abort", abort);
    }
    function finish(status: Exit) {
      ipc?.finish();
      settled = true;
      clearExitHooks();
      // The channel has queued its last messages, and the program learns of the exit after them.
      try {
        frame.run(queueReport, undefined, [status]);
      } finally {
        // onExit is the last callback in the spawn frame.
        frame.release();
      }
    }
    function queueReport(status: Exit) {
      internal.nextTick(() => report(status));
    }
    function report(status: Exit) {
      const isSignal = status.kind === SIGNALED;
      child.exitCode = isSignal ? null : status.code;
      child.signalCode = isSignal ? signalName(status.code) : null;
      resolveExit(isSignal ? 128 + status.code : status.code);
      const { onExit } = spec.listeners;
      if (!onExit) return;
      // Whoever waits for `exited` comes first, as in Bun. `exited` can't fail any more. An error of onExit is one of its tick.
      void exited.then(() => internal.nextTick(() => Reflect.apply(onExit, spec.options, [child, child.exitCode, child.signalCode, null])));
    }
    function close() {
      if (closed) return;
      closed = true;
      try {
        workerChildren.delete(child);
        ipc?.end();
        sink.destroy();
      } finally {
        frame.release();
      }
    }
    function refreshRef() {
      waiter.ref = referenced && (!settled || states.some((state) => state.fd >= 0 && state.ready()));
    }
    function step() {
      if (closed) return true;
      // Read ready output before consuming exit so a fast child's buffered stdout/stderr
      // resolves its pending reader ahead of child.exited / Node 'exit' listeners.
      let progress = false;
      for (const state of states) if (readPipe(state, state.consume)) progress = true;
      if (!settled) {
        const status = waitChild(spec);
        if (status) {
          sink.destroy(Object.assign(new Error("stdin closed before drain"), { code: "EPIPE", errno: -32, syscall: "write" }));
          finish(status);
          progress = true;
        }
      }
      if (!settled) {
        try {
          if (sink.flush()) progress = true;
        } catch (error) {
          // The child closed its stdin with input still queued: drop the input, but the child
          // keeps running. Only that EPIPE is tolerated; anything else fails the child.
          if ((error as { code?: string }).code !== "EPIPE") throw error;
          sink.destroy();
          progress = true;
        }
      }
      if (settled && states.every((state) => state.fd < 0)) {
        if (!isWorker) close();
        return true;
      }
      refreshRef();
      return progress ? "progress" : false;
    }
    // What the idle event loop sleeps on: output, a blocked stdin write, and the exit itself.
    function subscriptions() {
      const list: Uint8Array[] = [];
      for (const state of states) if (state.fd >= 0 && state.ready()) list.push(poll.readable(state.fd));
      if (!settled) {
        list.push(poll.childExit(spec.pid));
        list.push(sink.watch());
      }
      return internal.concatBytes(list);
    }
    function fail(error: unknown) {
      try {
        teardown(error);
      } finally {
        close();
      }
    }
    /** Ends a child that still runs. Its public outcome is settled without it. */
    function abandon() {
      if (settled || spec.outcome) return;
      terminate(spec);
      collectLater(spec);
    }
    function teardown(error: unknown) {
      abandon();
      settled = true;
      clearExitHooks();
      for (const state of states) {
        if (state.fd >= 0) native.procClose(state.fd);
        state.fd = -1;
        state.error(error);
      }
      sink.destroy(error);
      close();
      rejectExit(error);
    }
    Object.defineProperty(child, "_finishWorker", { value: close });
    if (spec.worker) Object.defineProperty(child, "_workerChannel", { value: spec.worker });
    Object.defineProperty(child, "_abortWorker", { value() {
      try {
        abortWorker();
      } finally {
        frame.release();
      }
    } });
    function abortWorker() {
      abandon();
      for (const state of states) {
        if (state.fd >= 0) native.procClose(state.fd);
        state.fd = -1;
        state.end();
      }
      settled = true;
      resolveExit(1);
      close();
    }
    registered = true;
    internal.addIoWaiter(waiter);
    if (isWorker) trackWorkerChild(child, spec);
    const onSpawn = spec.options._onSpawn;
    // The tick keeps the frame of now, also when a short child is over before it.
    if (typeof onSpawn === "function") internal.nextTick(() => Reflect.apply(onSpawn, spec.options, []));
    supplyInput(sink, () => initialInput(spec.input, sink));
    if (Number(spec.options.timeout) > 0) timer = internal.realTimers.setTimeout(() => { child.exitedDueToTimeout = true; child.kill(spec.options.killSignal); }, Number(spec.options.timeout));
    // The timeout of `Bun.spawn` keeps the parent alive, also after `unref()`. That of Node doesn't.
    if (spec.options._ipcTarget) timer?.unref();
    if (spec.options.signal) {
      abort = () => child.kill(spec.options.killSignal);
      spec.options.signal.addEventListener("abort", abort, { once: true });
    }
    return child;
  }

  /** Opens the channel of a child that has one. Its messages go to the ChildProcess of `node:child_process`, or to the options of `Bun.spawn`. */
  function openChannel({ ipc: ends, options, listeners }: Started, child: Child): BunWasm.ChildIpc | undefined {
    if (!ends) return undefined;
    const { open } = internal.require("child_ipc");
    if (options._ipcTarget) return open(options._ipcTarget, ends);
    const target: BunWasm.NodeEmitter = new (internal.require("events"))();
    const { ipc, onDisconnect } = listeners;
    if (ipc) target.on("message", message => Reflect.apply(ipc, child, [message, child, undefined]));
    if (onDisconnect) target.on("disconnect", () => Reflect.apply(onDisconnect, child, [true]));
    // `Bun.spawn` has no event for a failure: only the callback of `send` hears of it.
    target.on("error", () => {});
    return open(target, ends);
  }

  /** Every child has these methods, as in Bun. Without a channel they say that it is closed. */
  function openIpc(spec: Started, child: Child): BunWasm.ChildIpc | undefined {
    const ipc = openChannel(spec, child);
    Object.defineProperty(child, "connected", { get: () => ipc?.connected ?? false });
    child.send = (message, handle, sendOptions, callback) => {
      if (ipc?.connected) return ipc.send(message, handle, sendOptions, callback);
      throw Object.assign(new Error("Subprocess.send() can only be used if an IPC channel is open."), { code: "ERR_IPC_CHANNEL_CLOSED" });
    };
    child.disconnect = () => { if (ipc?.connected) ipc.disconnect(); };
    return ipc;
  }

  function spawnSync(cmd: unknown, options?: SpawnOptions): Loose {
    validateCommandLength(cmd);
    const spec = start(cmd, options, true);
    const chunks: Uint8Array[][] = [[], []];
    const states = spec.outputFds.map((fd): OutputState => ({ fd, ready: () => true, end() {}, error() {}, consume() {} }));
    const sink = writer(spec.stdinFd);
    const started = native.now();
    const maxBuffer = spec.options.maxBuffer === undefined ? DEFAULT_MAX_BUFFER : Number(spec.options.maxBuffer);
    const timeout = Number(spec.options.timeout);
    const sizes = [0, 0];
    let status: Exit | null = null;
    let timedOut = false;
    let result: Loose;
    function wait() {
      const list: Uint8Array[] = [];
      for (const state of states) if (state.fd >= 0) list.push(poll.readable(state.fd));
      if (!status) list.push(poll.childExit(spec.pid));
      list.push(sink.watch());
      const left = timeout > 0 && !status && !timedOut ? Math.max(1, Math.ceil(started + timeout - native.now())) : poll.FOREVER;
      native.procPoll(internal.concatBytes(list), left);
    }
    function outcome(extra: Record<string, unknown>) {
      const signalCode = status!.kind === SIGNALED ? signalName(status!.code) : null;
      return Object.assign({ pid: spec.pid, success: false, exitCode: status!.kind === EXITED ? status!.code : null, signalCode,
        stdout: Buffer.from(internal.concatBytes(chunks[0])), stderr: Buffer.from(internal.concatBytes(chunks[1])) }, extra);
    }
    function checkTimeout() {
      if (status || timedOut || !(timeout > 0) || native.now() - started < timeout) return;
      timedOut = true;
      const requested = native.procKill(spec.pid, signalNumber(spec.options.killSignal));
      if (requested < 0 && !(status = waitChild(spec))) throw processError(requested, "kill");
    }
    try {
      supplyInput(sink, () => { initialInput(spec.input, sink); sink.end(); });
      while (!status || states.some((state) => state.fd >= 0)) {
        supplyInput(sink, () => { sink.flush(); });
        for (let i = 0; i < states.length; i++) readPipe(states[i], (chunk) => {
          sizes[i] += chunk.length;
          if (sizes[i] > maxBuffer) throw Object.assign(new Error("Child process output exceeds maxBuffer"), { code: "ENOBUFS" });
          chunks[i].push(chunk);
        });
        if (!status) status = waitChild(spec);
        checkTimeout();
        if (!status || states.some((state) => state.fd >= 0)) wait();
      }
      result = outcome({ success: status.kind === EXITED && status.code === 0, exitedDueToTimeout: timedOut });
    } catch (error) {
      if (!status) terminate(spec);
      while (!(status = waitChild(spec))) native.procPoll(poll.childExit(spec.pid), poll.FOREVER);
      result = outcome({ error });
    } finally {
      sink.destroy();
      for (const state of states) if (state.fd >= 0) native.procClose(state.fd);
    }
    return result;
  }

  // A deliberately small shell tokenizer. Shell operators and expansions never
  // escape into native executables; quoted JavaScript passed to bun -e is safe.
  function shellArgs(command: unknown) {
    const args: string[] = [];
    let token = "";
    let quote = "";
    let escaped = false;
    let active = false;
    for (const ch of String(command)) {
      if (escaped) { token += ch; escaped = false; active = true; continue; }
      if (ch === "\\" && quote !== "'") { escaped = true; active = true; continue; }
      if (quote) {
        if (ch === quote) quote = "";
        else token += ch;
        continue;
      }
      if (ch === "'" || ch === '"') { quote = ch; active = true; continue; }
      if (/\s/.test(ch)) {
        if (active) args.push(token);
        token = ""; active = false;
        continue;
      }
      if (/[|&;<>()$`*?{}[\]~]/.test(ch)) throw unsupported("Shell operators and expansion");
      token += ch; active = true;
    }
    if (quote || escaped) throw new TypeError("Unterminated shell quote");
    if (active) args.push(token);
    return args;
  }

  // The Node wrappers are deliberately duck-typed: their option bags and emitters mirror Node's own.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Loose = any;

  function nodeChildProcess() {
    const EventEmitter = internal.require("events");
    const { Readable, Writable } = internal.builtin("node:stream");

    /** Node has no such options, so what a program leaves there means nothing. */
    const NO_LISTENERS: Listeners = { ipc: undefined, onDisconnect: undefined, onExit: undefined };
    function nodeOptions(options: Loose = {}) {
      const io = options.stdio === undefined ? "pipe" : options.stdio;
      const stdio = Array.isArray(io) ? io : [io, io, io];
      const channels = stdio.filter((mode: unknown) => mode === "ipc").length;
      if (channels > 1) throw new TypeError("Only one IPC channel is allowed");
      if (stdio.slice(0, 3).includes("ipc")) throw unsupported("IPC in stdin/stdout/stderr");
      const serialization = options.serialization === undefined && channels === 0 ? undefined : internal.require("child_ipc").nodeSerialization(options.serialization);
      return Object.assign({}, options, { stdio, _ipc: channels === 1 ? serialization : undefined }, NO_LISTENERS);
    }

    function nodeArgv(command: string, args: string[], options: Loose) {
      if (options.shell) return shellArgs([command].concat(args).join(" "));
      return [command].concat(args);
    }

    function nodeReadable(stream: Loose) {
      if (!stream) return null;
      const reader = stream.getReader();
      let pumping = false;
      let ended = false;
      let resolveDrained: (() => void) | undefined;
      const drained = new Promise<void>((resolve) => { resolveDrained = resolve; });
      const complete = () => {
        ended = true;
        resolveDrained?.();
        resolveDrained = undefined;
      };
      const readable = new Readable({
        read() { void pump(); },
        destroy(error, callback) {
          ended = true;
          reader.cancel().then(
            () => { complete(); callback(error); },
            (failure: unknown) => { complete(); callback(error ?? failure); },
          );
        },
      });
      function pump() {
        if (pumping || ended) return;
        pumping = true;
        const stepRead = () => {
          reader.read().then(
            ({ value, done }: { value?: Uint8Array; done: boolean }) => {
              try {
                if (ended) { pumping = false; return; }
                if (done) {
                  pumping = false;
                  complete();
                  readable.push(null);
                  return;
                }
                if (readable.push(Buffer.from(value!)) && !ended) {
                  stepRead();
                  return;
                }
                pumping = false;
              } catch (error) {
                pumping = false;
                readable.destroy(error);
              }
            },
            (error: unknown) => {
              pumping = false;
              readable.destroy(error);
            },
          );
        };
        stepRead();
      }
      (readable as Loose)._childDrained = drained;
      void pump();
      return readable;
    }

    function nodeWritable(sink: Loose) {
      if (!sink) return null;
      return new Writable({
        write(chunk, encoding, callback) {
          let completed = false;
          const complete = (error?: unknown) => {
            if (completed) return;
            completed = true;
            callback(error);
          };
          try { sink.write(typeof chunk === "string" ? Buffer.from(chunk, encoding) : chunk, complete); }
          catch (error) { complete(error); }
        },
        final(callback) {
          try { sink.end(undefined, callback); }
          catch (error) { callback(error); }
        },
        destroy(error, callback) { sink.destroy(error); callback(error); },
      });
    }

    class ChildProcess extends (EventEmitter as unknown as new() => Loose) {
      constructor() {
        super();
        this.pid = undefined;
        this.exitCode = null;
        this.signalCode = null;
        this.killed = false;
        this.connected = false;
        this.stdin = null;
        this.stdout = null;
        this.stderr = null;
        this.stdio = [null, null, null];
      }
      kill(signal = "SIGTERM") {
        if (!this._child || this.exitCode !== null || this.signalCode !== null) return false;
        this._child.kill(signal);
        this.killed = signalNumber(signal) !== 0;
        return true;
      }
      ref() { if (this._child) this._child.ref(); return this; }
      unref() { if (this._child) this._child.unref(); return this; }
      send(message: unknown, handle?: unknown, options?: unknown, callback?: unknown) {
        if (!this.channel) throw Object.assign(new Error("Channel is closed"), { code: "ERR_IPC_CHANNEL_CLOSED" });
        return this.channel.send(message, handle, options, callback);
      }
      disconnect() {
        if (!this.channel) throw Object.assign(new Error("IPC channel is already disconnected"), { code: "ERR_IPC_DISCONNECTED" });
        this.channel.disconnect();
      }
    }

    function drainNodeOutputs(child: Loose) {
      for (const stream of [child.stdout, child.stderr]) stream?.resume();
      return Promise.all(child._drains);
    }

    function reportExit(child: Loose, code: number) {
      child.signalCode = child._child.signalCode;
      child.exitCode = child.signalCode === null ? code : null;
      child.emit("exit", child.exitCode, child.signalCode);
      // Web stream completion schedules Node stream end callbacks as immediates.
      // Give those callbacks a turn before close, including unread output pipes.
      // Output drains never reject; they resolve once both pipes close.
      void drainNodeOutputs(child).then(() => internal.realTimers.setImmediate(() => child.emit("close", child.exitCode, child.signalCode)));
    }

    function nodeSpawnError(error: Loose, command: string, args: string[], sync: boolean) {
      // Preserve arbitrary AbortSignal reasons, including null; only errors have spawn metadata.
      if (error !== null && typeof error === "object") Object.assign(error, {
        syscall: `${sync ? "spawnSync" : "spawn"} ${command}`, path: String(command), spawnargs: args.slice(),
      });
      return error;
    }

    function failedNodeChild(child: Loose, error: Loose, options: Loose) {
      const piped = (fd: number) => options.stdio[fd] === undefined || options.stdio[fd] === null || options.stdio[fd] === "pipe";
      child.stdin = piped(0) ? new Writable({ write(_chunk, _encoding, callback) { callback(); }, final(callback) { callback(); } }) : null;
      child.stdout = piped(1) ? new Readable({ read() {} }) : null;
      child.stderr = piped(2) ? new Readable({ read() {} }) : null;
      child.stdio = [child.stdin, child.stdout, child.stderr];
      internal.nextTick(() => {
        child.exitCode = error?.errno ?? -2;
        child.emit("error", error);
        child.stdin?.destroy();
        for (const stream of [child.stdout, child.stderr]) if (stream) { stream.resume(); stream.push(null); }
        internal.realTimers.setImmediate(() => child.emit("close", child.exitCode, null));
      });
      return child;
    }

    function nodeSpawn(command: string, args?: Loose, options?: Loose) {
      if (!Array.isArray(args)) { options = args || {}; args = []; }
      options = nodeOptions(options);
      const child = new ChildProcess();
      const argv = nodeArgv(command, args, options);
      child.spawnfile = String(command);
      child.spawnargs = argv;
      try { child._child = spawn(argv, Object.assign({}, options, { _onSpawn: () => child.emit("spawn"), _ipcTarget: child })); } catch (error) {
        return failedNodeChild(child, nodeSpawnError(error, command, args, false), options);
      }
      child.pid = child._child.pid;
      child.stdin = nodeWritable(child._child.stdin);
      child.stdout = nodeReadable(child._child.stdout);
      child.stderr = nodeReadable(child._child.stderr);
      child.stdio = [child.stdin, child.stdout, child.stderr].concat(options.stdio.slice(3).map(() => null));
      child._drains = [child.stdout, child.stderr].filter(Boolean).map((stream) => stream._childDrained);
      if (options.signal) {
        const aborted = () => child.emit("error", Object.assign(new Error("The operation was aborted"), { name: "AbortError", code: "ABORT_ERR", cause: options.signal.reason }));
        options.signal.addEventListener("abort", aborted, { once: true });
        child.once("close", () => options.signal.removeEventListener("abort", aborted));
      }
      child._child.exited.then((code: number) => reportExit(child, code), (error: unknown) => {
        const failure = nodeSpawnError(error, command, args, false);
        child.exitCode = failure?.errno ?? -2;
        child.emit("error", failure);
        child.stdin?.destroy();
        // Startup errors still drain/close their existing descriptors, just like successful exits.
        // Output drains never reject; they resolve once both pipes close.
        void drainNodeOutputs(child).then(() => internal.realTimers.setImmediate(() => child.emit("close", child.exitCode, null)));
      });
      return child;
    }

    function nodeSpawnSync(command: string, args?: Loose, options?: Loose) {
      if (!Array.isArray(args)) { options = args || {}; args = []; }
      options = nodeOptions(options);
      const argv = nodeArgv(command, args, options);
      const config = Object.assign({}, options);
      if (options.input !== undefined) config.stdio = [options.input].concat(options.stdio.slice(1));
      let result: Loose;
      try { result = spawnSync(argv, config); } catch (error) {
        return { pid: 0, status: null, signal: null, output: null, stdout: undefined, stderr: undefined,
          error: nodeSpawnError(error, command, args, true) };
      }
      const signal = result.signalCode;
      if (result.error) nodeSpawnError(result.error, command, args, true);
      if (result.exitedDueToTimeout) result.error = Object.assign(new Error("spawnSync timed out"), { code: "ETIMEDOUT", errno: -110, syscall: "spawnSync", path: String(command) });
      const encoding = options.encoding;
      const stdout = options.stdio[1] === "inherit" || options.stdio[1] === "ignore" ? null : encoding && encoding !== "buffer" ? result.stdout.toString(encoding) : result.stdout;
      const stderr = options.stdio[2] === "inherit" || options.stdio[2] === "ignore" ? null : encoding && encoding !== "buffer" ? result.stderr.toString(encoding) : result.stderr;
      return { pid: result.pid, status: result.error || signal ? null : result.exitCode, signal,
        output: [null, stdout, stderr], stdout, stderr, error: result.error };
    }

    function failure(command: string, result: Loose) {
      const { error, ...details } = result;
      if (error) return Object.assign(error, details);
      return Object.assign(new Error(`Command failed: ${command}\n${result.stderr}`), result, { code: result.status });
    }

    function execFileSync(command: string, args?: Loose, options?: Loose) {
      const result = nodeSpawnSync(command, args, options);
      if (result.error || result.status !== 0) throw failure(command, result);
      return result.stdout;
    }

    function execSync(command: string, options?: Loose) {
      const argv = shellArgs(command);
      return execFileSync(argv[0], argv.slice(1), options);
    }

    function execFile(command: string, args?: Loose, options?: Loose, callback?: Loose) {
      if (typeof args === "function") { callback = args; args = []; options = {}; }
      else if (!Array.isArray(args)) { callback = options; options = args || {}; args = []; }
      if (typeof options === "function") { callback = options; options = {}; }
      options = Object.assign({ maxBuffer: 1024 * 1024 }, options);
      const child = nodeSpawn(command, args, options);
      const out: Loose[] = [];
      const err: Loose[] = [];
      let reported = false;
      const sizes = [0, 0];
      function collect(chunk: Loose, parts: Loose[], fd: number) {
        sizes[fd] += chunk.length;
        if (sizes[fd] <= options.maxBuffer) { parts.push(Buffer.from(chunk)); return; }
        child.kill(options.killSignal);
        complete(Object.assign(new Error("Child process output exceeds maxBuffer"), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }));
      }
      if (child.stdout) child.stdout.on("data", (chunk: Loose) => collect(chunk, out, 0));
      if (child.stderr) child.stderr.on("data", (chunk: Loose) => collect(chunk, err, 1));
      function complete(error?: Loose) {
        if (reported) return;
        reported = true;
        const encoding = options.encoding === undefined ? "utf8" : options.encoding;
        const stdout = encoding === "buffer" || encoding === null ? Buffer.concat(out) : Buffer.concat(out).toString(encoding);
        const stderr = encoding === "buffer" || encoding === null ? Buffer.concat(err) : Buffer.concat(err).toString(encoding);
        if (error) Object.assign(error, { stdout, stderr });
        if (typeof callback === "function") callback(error, stdout, stderr);
      }
      child.on("error", complete);
      child.on("close", (code: number, signal: string) => complete(code === 0 ? null : Object.assign(new Error(`Command failed: ${command}`), { code, signal, killed: child.killed })));
      return child;
    }

    function exec(command: string, options?: Loose, callback?: Loose) {
      if (typeof options === "function") { callback = options; options = {}; }
      const argv = shellArgs(command);
      return execFile(argv[0], argv.slice(1), options, callback);
    }

    function inheritedExecArgv(flags: string[]): string[] {
      const kept: string[] = [];
      for (let index = 0; index < flags.length; index++) {
        const flag = flags[index];
        if (flag === "-e" || flag === "--eval" || flag === "-p" || flag === "--print") index++;
        else kept.push(flag);
      }
      return kept;
    }

    function fork(modulePath: string, args?: Loose, options?: Loose) {
      if (!Array.isArray(args)) { options = args || {}; args = []; }
      options = options || {};
      // The parent's flags, less the code `bun run -e CODE entry` kept there: replayed in a child, it
      // would run instead of the child's entry.
      const execArgs = options.execArgv || inheritedExecArgv((process as unknown as BunWasm.GuestProcess).execArgv);
      const mode = options.stdio || (options.silent ? "pipe" : "inherit");
      const stdio = Array.isArray(mode) ? mode : [mode, mode, mode, "ipc"];
      if (!stdio.includes("ipc")) throw Object.assign(new Error("Fork requires an IPC channel"), { code: "ERR_CHILD_PROCESS_IPC_REQUIRED" });
      const config = Object.assign({}, options, { stdio });
      return nodeSpawn(options.execPath || (process as unknown as BunWasm.GuestProcess).execPath, execArgs.concat([String(modulePath)], args), config);
    }

    const custom = Symbol.for("nodejs.util.promisify.custom");
    function promisified(fn: Loose) {
      return (...args: Loose[]) => {
        let child: Loose;
        const promise: Loose = new Promise((resolve, reject) => {
          child = fn(...args, (error: Loose, stdout: Loose, stderr: Loose) => error ? reject(error) : resolve({ stdout, stderr }));
        });
        promise.child = child;
        return promise;
      };
    }
    exec[custom] = promisified(exec);
    execFile[custom] = promisified(execFile);
    return { ChildProcess, spawn: nodeSpawn, spawnSync: nodeSpawnSync, exec, execSync, execFile, execFileSync, fork };
  }

  return { spawn, spawnWorker, spawnSync, nodeChildProcess, which };
})
