// The modules that complete the exports of the runtime's Node modules (docs/bun-builtins.md).
declare namespace BunWasm {
  /** Makes Bun's error of a code (docs/bun-builtins.md): `constructor` names its class, and the arguments are Bun's. */
  type MakeBuiltinError = (code: string, constructor: string, ...args: unknown[]) => Error;
  interface NodeChecks {
    error: MakeBuiltinError;
    validateString(value: unknown, name: string): void;
    validateBoolean(value: unknown, name: string): void;
    validateFunction(value: unknown, name: string): void;
    validateObject(value: unknown, name: string, flags?: number): void;
    validateArray(value: unknown, name: string, minLength?: number): void;
    validateBuffer(value: unknown, name?: string): void;
    validateInteger(value: unknown, name: string, min?: number, max?: number): void;
    validateInt32(value: unknown, name: string, min?: number, max?: number): void;
    validateUint32(value: unknown, name: string, positive?: boolean): void;
    validateNumber(value: unknown, name: string, min?: number, max?: number): void;
    validateOneOf(value: unknown, name: string, values: readonly unknown[]): void;
    validateAbortSignal(value: unknown, name: string): void;
    validateLinkHeaderValue(value: unknown): string;
  }
  /** A message for a code whose text takes more than its arguments (bun_native_errors.ts). */
  type MakeErrorMessage = (args: readonly unknown[], create: (message: string, fields?: object) => Error & { code?: string }) => Error;
  type KindCheck = "isMap" | "isSet" | "isRegExp" | "isTypedArray";
  /** What bun_extras.ts and others take from the global Bun. */
  interface BunNames { isMainThread: boolean; randomUUIDv7(): string; readableStreamToBytes(stream: ReadableStream<unknown>): Promise<Uint8Array> }
  interface TextCluster { add(codePoint: number, packed: number): void; readonly width: number }
  interface TextClusterBreaks { next(packed: number): boolean; restart(packed: number): void }
  interface TextWidth {
    PLAIN: RegExp;
    Cluster: new (codePoint: number, packed: number, isAmbiguousWide: boolean) => TextCluster;
    ClusterBreaks: new () => TextClusterBreaks;
    classify(codePoint: number): number;
    codePointWidth(codePoint: number, isAmbiguousWide: boolean): number;
    afterSequence(text: string, at: number): number;
    afterSequences(text: string, at: number): number;
    strip(text: string): string;
    visibleWidth(text: string, isAmbiguousWide: boolean): number;
    stringWidth(input: unknown, options?: unknown): number;
    closingCode(code: number): number;
  }
  type UrlPathBuffer = (path: unknown, options?: { windows?: boolean }) => Uint8Array;
  interface NativeErrors {
    coded<T extends Error>(error: T, code: string): T & { code: string };
    maker(code: string): MakeErrorMessage | undefined;
    received(value: unknown): string;
    quoted(value: unknown): string;
    shown(value: unknown): string;
  }
  type Thrower = (...args: unknown[]) => never;
  interface Unsupported {
    error(what: string, why: string): Error & { code: string };
    thrower(what: string, why: string): Thrower;
    throwers<Name extends string>(owner: string, why: string, names: readonly Name[]): Record<Name, Thrower>;
    unusable(what: string, why: string): object;
  }
  interface HistogramHooks {
    createHistogram(lowest: number, highest: number, figures: number): object;
    monitorEventLoopDelay(): object;
    enableEventLoopDelay(target: object, resolution: number): void;
    disableEventLoopDelay(): void;
  }
  interface HttpCommon {
    validateHeaderName(name: unknown, label?: string): string;
    validateHeaderValue(name: unknown, value: unknown): void;
  }
  interface TlsCertificates {
    roots(): readonly string[];
    getCACertificates(type?: unknown): readonly string[];
    setDefaultCACertificates(certificates: unknown): void;
    convertALPNProtocols(protocols: unknown, out: { ALPNProtocols?: Uint8Array }): void;
    chosen(): readonly string[] | undefined;
    getCiphers(): string[];
    parseCertString(): never;
  }
  /** What worker_messaging.ts adds to a thread (docs/bun-patches/node-worker-messaging.md). */
  type ThreadMessage = Record<string, unknown>;
  interface ThreadLinks {
    Kind: { readonly Message: string; readonly Result: string };
    threadId: number;
    /** The number of a path of workers, which is what a program calls a thread by. */
    threadIdOf(path: readonly number[]): number;
    route: readonly number[];
    /** Makes a message with what goes along; from then on the sender doesn't have it. */
    encode(value: unknown, transferList: unknown): unknown;
    decode(graph: unknown): unknown;
    /** Hands a command to the main thread. */
    root(body: ThreadMessage): void;
    /** Hands a message to the thread of a path. */
    down(path: WorkerRoute, body: ThreadMessage): void;
    hasPrefix(path: WorkerRoute, prefix: WorkerRoute): boolean;
    /** Whether this thread knows already that there is no such thread. */
    isMissing(thread: unknown): boolean;
  }
  interface ListenerOwner { rawListeners(event: string): Function[] }
  interface ThreadMessaging {
    postMessageToThread(target: unknown, value: unknown, transferList?: unknown, timeout?: unknown): Promise<void>;
    receive(body: ThreadMessage): void;
    settle(body: ThreadMessage): void;
    /** On the main thread: a message goes on to the thread of `target`, which owes an answer. */
    expectAnswer(body: ThreadMessage, target: WorkerRoute): void;
    answer(body: ThreadMessage): void;
    /** On the main thread: the thread of `path` has ended, and with it each one that it started. */
    gone(path: WorkerRoute): void;
  }
  interface Native {
    timeOrigin(): number;
    /** The certificates that are compiled in, as DER. */
    tlsRoots(): Uint8Array[];
  }
  interface LazyExports {
    <Target extends object>(target: Target, names: readonly string[], load: () => object): Target;
    readLate(target: object, names: readonly string[]): void;
  }
  interface Internal {
    /** The check of assert.ok(), which node:test uses too. Set by assert.ts. */
    innerOk?(fn: Function, argLen: number, value: unknown, message?: unknown): void;
    require(name: "assert"): Function;
    /** Built-in modules that only the name with `node:` loads. */
    readonly prefixOnlyBuiltins: readonly string[];
    makeRequire(path: string): (id: string) => unknown;
    readonly Module: Function;
    readonly moduleCache: Record<string, unknown>;
    require(name: "source_map"): Function;
    require(name: "module_compile_cache"): ModuleCompileCache;
    require(name: "unsupported"): Unsupported;
    require(name: "node_kdf"): object;
    require(name: "http2_settings"): object;
    require(name: "http2_request"): Function;
    require(name: "http2_response"): Function;
    require(name: "text_width_table"): { classes: readonly number[]; runs: string };
    require(name: "text_width"): TextWidth;
    require(name: "bun_extras"): { invalidArgument(message: string): Error };
    require(name: "subtle_supports"): (operation: string, algorithm: unknown, extra: unknown) => boolean;
    require(name: "net_accepts"): () => void;
    require(name: "bun_hash_classes"): { SHA1: { hash(bytes: Uint8Array): Uint8Array } };
    require(name: "wrap_ansi"): (input: unknown, columns?: unknown, options?: unknown) => string;
    require(name: "slice_ansi"): (input: unknown, start?: unknown, end?: unknown, ellipsis?: unknown, ambiguousIsNarrow?: unknown) => string;
    require(name: "url_path_buffer"): UrlPathBuffer;
    require(name: "histogram"): (error: MakeBuiltinError) => HistogramHooks;
    require(name: "http_common"): HttpCommon;
    require(name: "http2_constants"): Record<string, string | number>;
    require(name: "tls_certificates"): TlsCertificates;
    require(name: "worker_messaging"): (links: ThreadLinks) => ThreadMessaging;
    require(name: "bun_native_errors"): NativeErrors;
    require(name: "bun_native_hooks"): (error: MakeBuiltinError) => (symbol: string) => unknown;
    require(name: "bun_builtins"): { require(id: string): object; error: MakeBuiltinError };
    require(name: "node_checks"): NodeChecks;
    require(name: "lazy_exports"): LazyExports;
    /** The names of a module that an ES import reads only when the program does. */
    lateExports?: WeakMap<object, Set<string>>;
    require(name: "mime_type"): (error: MakeBuiltinError) => { MIMEType: Function; MIMEParams: Function };
    require(name: "dns"): { bun(): object; resolver(): object };
    require(name: "util_extras"): object;
    require(name: "process_extras"): {
      assert(value: unknown, message?: unknown): void;
      callRef(value: unknown, method: "ref" | "unref"): void;
      debugPort(): number;
      setDebugPort(value: unknown): void;
      importView(process: object): object;
    };
  }
}
