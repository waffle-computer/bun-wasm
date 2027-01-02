interface SymbolConstructor {
  readonly dispose: unique symbol;
  readonly asyncDispose: unique symbol;
}

declare namespace BunWasm {
  type FunctionKind = "normal" | "async" | "generator" | "async-generator";
  type PrepareGoal = "script" | "eval" | "wrapper";
  interface PreparedSource {
    version: number;
    alreadyPrepared: boolean;
    edits: Int32Array;
    columns: Int32Array;
    fallback: string | null;
    spreadEval: number;
    unhookedAwaitUsing: number;
  }
  interface PreparedColumns { version: number; columns: Int32Array; }
  /** Builtins captured by bootstrap.js before user code can replace the globals. */
  interface Primordials {
    readonly Boolean: BooleanConstructor;
    readonly FinalizationRegistry: FinalizationRegistryConstructor;
    readonly objectEntries: typeof Object.entries;
  }
  interface Internal {
    readonly primordials: Primordials;
    isProgramScriptHash?(hash: string): boolean;
    stringIsWellFormed(value: string): boolean;
    /** ERR_INVALID_ARG_TYPE's "Received ..." text (received_value.ts), resolved at bootstrap. */
    describeReceived(value: unknown, inspectObject: (value: object) => string): string;
    stringIntrinsics: {
      slice(value: string, start?: number, end?: number): string;
      indexOf(value: string, search: string, position?: number): number;
      lastIndexOf(value: string, search: string, position?: number): number;
      Int32Array: Int32ArrayConstructor;
    };
    mainPath: string;
    prepareText(source: string, goal: PrepareGoal, origin: string, name?: string): string;
    prepareFunctionArgs(args: string[], kind: FunctionKind, name?: string): string[];
    /** `(function (scope, scope_typeof) {…})` source for `evalScript(text, name, 0)`: references the
     * source leaves free read their scope parameter, and the final top-level expression statement
     * returns. Throws SyntaxError before anything runs when the parser rejects the source. */
    preparedColumns: Map<string, PreparedColumns>;
    preparation: {
      version: number; realm: string; counters: Record<string, number>;
      correctPosition(name: string, line: number, column: number): number;
      cacheBytes(): number; columnBytes(): number;
    };
  }
  interface Native {
    readonly prepareVersion: number;
    readonly contextHooks: boolean;
    readonly preparedColumns: Map<string, PreparedColumns>;
    preparedSourceURL(version: number, name: string, columns: readonly number[], origin: string): string;
    preparedSourceName(filename: unknown): string | undefined;
    preparedSourceOrigin(filename: unknown): string | undefined;
    correctPreparedColumn(filename: string, line: number, column: number): number;
    prepareSource(source: string, goal: PrepareGoal): string;
    prepareFunction(args: readonly string[], kind: FunctionKind, hooks: boolean): string;
    resolve(specifier: string, referrer: string, require: boolean): string;
    resolveImport(specifier: string, referrer: string, mode: import("./import_mode_types").ImportMode): string;
    experimentalStreamIter?(): boolean;
    modulePath(name: string): string;
    importModule(path: string, started?: () => void): Promise<unknown>;
    utf8Encode(value: string): Uint8Array<ArrayBuffer>;
    nodePath: {
      resolveWindows(cwd: Uint8Array, paths: Uint8Array[]): Uint8Array;
      // Windows operations only; POSIX operations run in src/js/path.ts.
      lexicalString(operation: "isAbsolute", path: string): boolean;
      lexicalString(operation: "parse", path: string): Record<"root" | "dir" | "base" | "ext" | "name", string>;
      lexicalString(operation: "basename" | "dirname" | "extname" | "normalize", path: string, suffix?: string): string;
      lexicalUnits(operation: "isAbsolute", path: Uint8Array): boolean;
      lexicalUnits(operation: "parse", path: Uint8Array): Record<"root" | "dir" | "base" | "ext" | "name", Uint8Array>;
      lexicalUnits(operation: "basename" | "dirname" | "extname" | "normalize", path: Uint8Array, suffix?: Uint8Array): Uint8Array;
      joinString(paths: readonly string[]): string;
      joinUnits(paths: readonly Uint8Array[]): Uint8Array;
      relativeString(from: string, to: string): string;
      relativeUnits(from: Uint8Array, to: Uint8Array): Uint8Array;
    };
    /** Whether the host's own `ReadableStream` takes `type: "direct"`. */
    hasDirectStreams?: boolean;
    /** The host's own `Request`, whose constructor checks a request's options. */
    PlatformRequest?: typeof Request;
    // Network handles (network_natives.rs). A result below zero is -1 for a failure that
    // `hostError` tells, -2 for "nothing yet", or -3 for a handle that nobody has.
    hostLocalAddr(handle: number): string | number;
    /** A leading NUL makes it a name without a file. The file goes when the server closes. */
    hostListenPath(path: string): number;
    hostConnectPath(path: string): number;
    /** 0, or a negated error number. */
    terminalSetRawMode(fd: number, raw: boolean): number;
    terminalSize(fd: number): readonly [columns: number, rows: number] | number;
    /** `[{ address, family }]` as JSON. Why there is none, `hostError(0)` tells. */
    hostLookup(hostname: string, family: 0 | 4 | 6, hints: number): string | number;
    hostClose(handle: number): number;
    registerObjectModule(name: string): string;
    /** mock.module(spec) from `from`: later imports and requires of its target load the returned module key. */
    mockModule(spec: string, from: string): string;
    /** The path or builtin name a mock.module() key replaces. */
    mockTarget(key: string): string | undefined;
    /** Bun.markdown (bunwasm-build markdown.rs): ("html" | "ansi", text, options JSON). */
    markdown(mode: "html" | "ansi", text: Uint8Array, options: string): string;
    /** Bun.color (bunwasm-build color.rs): (format, CSS text) or (format, undefined, r, g, b, a). */
    color(format: string, css?: Uint8Array, red?: number, green?: number, blue?: number, alpha?: number): unknown;
    clearObjectModules(): void;
    /** The running engine's `process.versions` entry; absent when the host reports none. */
    readonly engineVersion?: readonly [key: string, version: string];
    /** 0 lets a signal do what it does by itself, 1 ignores it, 2 keeps it for `nextSignal`. 0, or a negated error number. */
    signalDisposition(signal: number, disposition: number): number;
    /** The next signal that came for a handler, or 0. */
    nextSignal(): number;
    globMatch(pattern: string, path: string): boolean;
    globScan(pattern: string, cwd: string, dot: boolean, absolute: boolean, followSymlinks: boolean,
      throwErrorOnBrokenSymlink: boolean, onlyFiles: boolean, followMatchedSymlinks?: boolean): string[];
    getAsyncContext(): unknown;
    setAsyncContext(context: unknown): void;
    runMicrotasks(): void;
    isExecutionUnwind?(error: unknown): boolean;
    exit(code?: number): never;
    abort(): never;
  }

  type GlobScanOptions = Parameters<Native["globScan"]> extends [pattern: string, ...options: infer Options] ? Options : never;

  interface Internal {
    defineGlobal(name: string, value: unknown): void;
    stringDecoderMaxLength?: number;
    require(name: "buffer_source"): {
      empty: Uint8Array;
      isBuffer(input: unknown): input is ArrayBufferLike;
      viewBytes(view: ArrayBufferView): Uint8Array;
      inputBytes(input: ArrayBufferLike | ArrayBufferView): Uint8Array;
      readBufferSource(input: unknown): Uint8Array;
    };
    require(name: "jsc_internals"): {
      isLatin1String(value: unknown): boolean;
      isUTF16String(value: unknown): boolean;
    };
    require(name: "node_url"): { fileURLToPath(url: string | URL): string };
    readonly native: Native;
    readonly builtinFactories: Record<string, () => object>;
    isRegisteredBuiltin(spec: unknown): boolean;
    /** bun_test.js: settles async mock.module() factories before a module graph that loads `name` links. */
    mockImportReady?: (name: string) => Promise<void> | undefined;
    /** Drops a cached builtin so its factory's settled value replaces it. */
    forgetBuiltin(id: string): void;
    /** Builtins whose `default` key is their default export: mock.module() results. */
    readonly esmShapedBuiltins: Set<string>;
    /** A builtin's exports and default export, for import. */
    builtinImport(id: string): [exports: unknown, defaultExport: unknown, late?: ReadonlySet<string>];
    /** bun_test.js: a mock.module() key's exports for import. */
    mockImport?: (id: string) => unknown;
    readonly realTimers: import("./immediate_queue-types").ImmediateTimers;
    /** What programs call as the globals of these names. Fake timers do not change them. */
    readonly timers: { setInterval(callback: () => void, delay: number): { unref(): void }; clearInterval(handle: unknown): void };
    require(name: "net_address"): {
      isIP(value: string): 0 | 4 | 6;
      isIPv6(value: string): boolean;
      isTcpListenOptions(value: { path?: unknown; port?: unknown }): boolean;
      port(value?: unknown): number;
      error<T extends Error>(Ctor: new(message: string) => T, code: string, message: string): T & { code: string };
    };
    require(name: "path"): { resolve(...paths: string[]): string; dirname(path: string): string; basename(path: string): string };
    runInContext<This, Args extends readonly unknown[], R>(context: unknown, callback: (this: This, ...args: Args) => R, receiver: This, args: Args): R;
    handleUncaught(error: unknown): boolean;
  }
  interface AsyncResourceOptions { triggerAsyncId?: number; requireManualDestroy?: boolean }
  interface AsyncResource {
    runInAsyncScope<Args extends unknown[], Result>(callback: (...args: Args) => Result, receiver: unknown, ...args: Args): Result;
    asyncId(): number;
    triggerAsyncId(): number;
    emitDestroy(): this;
  }
  interface AsyncHooks {
    AsyncResource: { new(type: string, options?: AsyncResourceOptions): AsyncResource };
    AsyncLocalStorage: new<T>() => { getStore(): T | undefined; run<R>(store: T, callback: () => R): R };
  }
  interface Internal {
    builtin(name: "node:async_hooks"): AsyncHooks;
  }
  type EventListener = (...args: unknown[]) => void;
  type UncaughtCapture = (error: unknown, origin: "uncaughtException" | "unhandledRejection") => void;
  interface NodeEmitter {
    on(this: object, event: string | symbol, listener: EventListener): unknown;
    once(this: object, event: string | symbol, listener: EventListener): unknown;
    prependListener(this: object, event: string | symbol, listener: EventListener): unknown;
    prependOnceListener(this: object, event: string | symbol, listener: EventListener): unknown;
    removeListener(this: object, event: string | symbol, listener: EventListener): unknown;
    removeAllListeners(this: object, event?: string | symbol): unknown;
    emit(this: object, event: string | symbol, ...args: unknown[]): boolean;
    listenerCount(this: object, event: string | symbol): number;
    listeners(this: object, event: string | symbol): EventListener[];
    rawListeners(this: object, event: string | symbol): EventListener[];
    eventNames(this: object): (string | symbol)[];
    getMaxListeners(this: object): number;
    setMaxListeners(this: object, count: number): unknown;
  }
  interface Internal {
    require(name: "events"): { new(options?: { captureRejections?: boolean }): NodeEmitter; call(target: object): void; prototype: NodeEmitter };
    require(name: "v8"): { serialize(value: unknown): BufferBytes; deserialize(value: unknown): unknown };
    require(name: "structured_clone"): { structuredClone(value: unknown, options?: unknown): unknown; readonly uncloneableTags: ReadonlySet<string> };
    /** The ports and broadcast channels that keep the loop alive. A set, so that taking and
     * dropping a reference are each one operation that does nothing when repeated. */
    messagePortRefs: Set<object>;
    isMarkedAsUntransferable?: (value: unknown) => boolean;
    isMarkedAsUncloneable?: (value: object) => boolean;
  }
}

declare namespace BunWasm {
  interface ColorStream { hasColors?(): boolean; isTTY?: boolean }
  interface RuntimeProcess {
    exitCode?: number;
    cwd(): string;
    nextTick?(callback: (this: unknown, ...args: unknown[]) => unknown, ...args: unknown[]): void;
    emitWarning?(warning: Error): void;
    emitWarning?(message: string, kind?: string, code?: string): void;
    noDeprecation?: boolean;
    throwDeprecation?: boolean;
    pid?: number;
    env?: Record<string, string | undefined>;
    stdout?: ColorStream;
    stderr?: WorkerWritable;
    argv?: string[];
  }
}

declare var process: BunWasm.RuntimeProcess & {
  stdout: BunWasm.WorkerWritable;
  stderr: BunWasm.WorkerWritable;
};
declare const Buffer: unknown;
declare function setImmediate(callback: () => void): unknown;

declare namespace BunWasm {
  interface BufferBytes extends Uint8Array { toString(encoding?: string): string }
  interface BufferConstructor {
    from(data: unknown, encodingOrOffset?: string | number, length?: number): BufferBytes;
    isEncoding(encoding: string): boolean;
    isBuffer(value: unknown): value is BufferBytes;
  }
  interface CompressionTransform extends NodeEmitter {
    readonly destroyed: boolean;
    readonly writableEnded: boolean;
    readonly writableFinished: boolean;
    readonly writableLength: number;
    push(chunk: unknown): boolean;
    write(chunk: unknown, encoding?: string | (() => void), callback?: (error?: unknown) => void): boolean;
    end(chunk?: unknown): unknown;
    destroy(error?: unknown): this;
    _read(size: number): void;
    _transform(chunk: unknown, encoding: string, callback: (error?: unknown, result?: unknown) => void): void;
    _flush(callback: (error?: unknown, result?: unknown) => void): void;
    _destroy(error: unknown, callback: (error?: unknown, result?: unknown) => void): void;
  }
  interface CompressionConstructor { new(options?: object): CompressionTransform }
  interface WorkerReadable extends NodeEmitter {
    push(chunk: unknown): boolean;
    pipe(target: { write(chunk: unknown): unknown }): unknown;
    destroy(error?: unknown): void;
  }
  interface WorkerWritable extends NodeEmitter {
    write(chunk: unknown): unknown;
    end(): unknown;
  }
  interface Native {
    /** node:zlib processChunkSync: (data, mode, options JSON, dictionary, flush, chunkSize, maxOutputLength). */
    zlibConvert(data: Uint8Array, mode: string, options?: string, dictionary?: Uint8Array, flush?: number, chunkSize?: number, maxOutputLength?: number): Uint8Array;
    zstdCompress(data: Uint8Array, level: number): Uint8Array;
    zstdDecompress(data: Uint8Array): Uint8Array;
    crc32(data: Uint8Array, initial?: number): number;
    /** node:crypto and Bun hashers (node_digest.rs): (canonical name, data, output length). */
    nodeDigest(algorithm: string, data: Uint8Array, outputLength?: number): Uint8Array;
    nodeHmac(algorithm: string, key: Uint8Array, data: Uint8Array): Uint8Array;
    nodePbkdf2(algorithm: string, password: Uint8Array, salt: Uint8Array, iterations: number, keylen: number): Uint8Array;
    /** Bun.password (password.rs): (password, algorithm, bcrypt cost, argon2 memoryCost KiB, argon2 timeCost). */
    passwordHash(password: Uint8Array, algorithm: string, cost: number, memoryCost: number, timeCost: number): string;
    passwordVerify(password: Uint8Array, hash: Uint8Array, algorithm?: string): boolean;
    /** Bun.CSRF (csrf.rs): (algorithm, format, expiresIn ms, secret?, sessionId?). */
    csrfGenerate(algorithm: string, format: string, expiresIn: number, secret?: Uint8Array, sessionId?: Uint8Array): string;
    csrfVerify(token: Uint8Array, algorithm: string, format: string, maxAge: number, secret?: Uint8Array, sessionId?: Uint8Array): boolean;
    streams: {
      /** A node:zlib native handle: (mode, options JSON, dictionary). */
      codec(mode: string, options?: string, dictionary?: Uint8Array): number;
      /** One codec call into an `outLength` buffer. */
      write(handle: number, data: Uint8Array, flush: number, outLength: number): { bytes: Uint8Array; availIn: number };
      params(handle: number, level: number, strategy: number): void;
      /** Bun's CompressionStreamCoder: (format, decompress, highWaterMark, level). */
      webCodec(format: string, decompress: boolean, highWaterMark: number, level?: number): number;
      webStep(handle: number, data: Uint8Array, finish: boolean): { bytes: Uint8Array; more: boolean };
      decoder(label: string, fatal: boolean, ignoreBOM: boolean): { id: number; encoding: string };
      push(handle: number, data: Uint8Array, last: boolean): string;
      release(handle: number): void;
    };
    archive: {
      create(entries: [string, Uint8Array][], gzip: boolean, level: number, mtime: number): Uint8Array;
      files(bytes: Uint8Array, patterns: string[]): { name: string; bytes: Uint8Array; mtime: number }[];
      extract(bytes: Uint8Array, path: string, patterns: string[]): number;
    };
  }
  interface Internal {
    /** Short description of a value for ERR_INVALID_ARG_TYPE messages. */
    describe(value: unknown): string;
    nextTick(callback: (...args: unknown[]) => void, ...args: unknown[]): void;
    toUint8(value: ArrayBuffer | ArrayBufferView): Uint8Array;
    concatBytes(chunks: readonly Uint8Array[]): Uint8Array<ArrayBuffer>;
    require(name: "buffer"): { Buffer: BufferConstructor; kMaxLength?: number };
    require(name: "bun"): { isMainThread: boolean; write(path: unknown, data: Uint8Array): Promise<number> };
    require(name: "bun_provided_internals"): Record<string, unknown>;
    require(name: "direct_stream"): {
      directSource(source: object, highWaterMark: number, onController: (controller: object, error: (reason: unknown) => void) => void): UnderlyingDefaultSource<Uint8Array>;
      constructNativeReadable(target: Function, args: unknown[], newTarget: Function, original: unknown, onController: (controller: object, error: (reason: unknown) => void) => void): object;
    };
    require(name: "node_stream_core"): Record<string, unknown>;
    builtin(name: "node:readline"): { Interface: new(options: { input: unknown; crlfDelay: number }) => object };
    builtin(name: "node:tty"): {
      ReadStream: new (fd: number) => ProcessReader;
      WriteStream: { prototype: { getColorDepth(env?: unknown): number; hasColors(count?: unknown, env?: unknown): boolean } };
    };
    builtin(name: "node:stream"): {
      Duplex: unknown;
      Transform: CompressionConstructor;
      Readable: new(options: { read(): void; highWaterMark?: number; destroy?(error: unknown, callback: (error?: unknown) => void): void }) => NodeReadable;
      Writable: new(options: { write(chunk: unknown, encoding: string, callback: (error?: unknown) => void): void; final(callback: (error?: unknown) => void): void; destroy?(error: unknown, callback: (error?: unknown) => void): void }) => WorkerWritable;
      addAbortSignal: unknown;
    };
  }
  interface Internal { web: Pick<typeof globalThis, "AbortSignal" | "Blob" | "CloseEvent" | "DOMException" | "ErrorEvent" | "Event" | "EventTarget" | "MessageEvent" | "TextDecoder" | "URL"> & { Response: { _setUrl(response: Response, url: string): void }; URLSearchParams: new (init: object) => URLSearchParams; ReadableStream: typeof ReadableStream; parseForm(bytes: Uint8Array, contentType: string, fail: (reason: string) => Error): FormData } }
  type HTMLHandlerKind = "element" | "comments" | "text" | "doctype" | "end" | "endTag";
  interface HTMLStepEvent { handler: number; kind: HTMLHandlerKind }
  interface HTMLStep { output: Uint8Array; event?: HTMLStepEvent }
  interface HTMLTokenValues {
    tagName: string; setTagName: void; selfClosing: boolean; canHaveContent: boolean; namespaceURI: string;
    removed: boolean; attributes: [string, string][]; getAttribute: string | null; hasAttribute: boolean;
    setAttribute: void; removeAttribute: void; before: void; after: void; replace: void; prepend: void;
    append: void; setInnerContent: void; remove: void; removeAndKeepContent: void; onEndTag: number | undefined;
    text: string; setText: void; lastInTextNode: boolean; name: string | null; setName: void;
    publicId: string | null; systemId: string | null;
  }
  interface Native {
    htmlValidateSelector(selector: string): void;
    htmlCreate(registrations: string): number;
    htmlStep(id: number, action: "write" | "end" | "resume", bytes: Uint8Array): HTMLStep;
    htmlToken<K extends keyof HTMLTokenValues>(id: number, action: K, value: string, html: boolean, extra?: string | number): HTMLTokenValues[K];
    htmlClose(id: number): void;
  }
}

declare namespace BunWasm {
  type DataFormat = "XML" | "XML-bytes" | "XML-nodes" | "XML-nodes-bytes" | "JSON" | "JSONC" | "JSON5" | "TOML" | "YAML";
  type TestCallback = () => unknown;
  type TestRegistrar = (name: string, callback?: TestCallback, timeout?: number) => unknown;
  type TestHook = (callback: TestCallback, timeout?: number) => unknown;
  interface Native {
    /** `fatal` throws on invalid UTF-8 instead of substituting U+FFFD. */
    utf8Decode(bytes: Uint8Array, fatal?: boolean): string;
  }
  interface Internal {
    require(name: "formats"): { parse(input: unknown, format: DataFormat): unknown };
    require(name: "bun_test"): { exports: {
      test: TestRegistrar & Record<"skip" | "todo" | "only", TestRegistrar>;
      describe(name: string, callback: () => unknown): unknown;
    } & Record<"beforeAll" | "afterAll" | "beforeEach" | "afterEach", TestHook>;
      nodeTest: { fileGeneration(): number; markResult(todo: boolean, done: Function): void } };
  }
  interface Native {
    /** Host of `http://<domain>/` as the URL crate parses it, or "" when it does not parse. */
    domainToASCII(domain: string): string;
    /** Validated, normalized hostname with IDNA labels decoded, or "" for invalid input. */
    domainToUnicode(domain: string): string;
  }
  interface Internal {
    builtin(name: "node:querystring"): { parse(query: string): Record<string, unknown>; stringify(query: object): string };
  }
}

declare namespace BunWasm {
  interface CertificateData {
    raw: Uint8Array;
    subject?: string; issuer?: string;
    subjectEntries: [string, string][]; issuerEntries: [string, string][];
    validFrom: string; validTo: string; serialNumber: string; ca: boolean;
    subjectAltName?: string; infoAccess?: string; keyUsage?: string[];
    signatureAlgorithm: string; signatureAlgorithmOid: string;
    fingerprint: string; fingerprint256: string; fingerprint512: string;
  }
  interface CertificateBuffer extends Uint8Array { toString(encoding?: string): string }
  interface CertificateBufferFactory { from(value: Uint8Array | ArrayBuffer | string, encoding?: string): CertificateBuffer }
  interface CertificateKey {
    readonly type: "public" | "private" | "secret";
    readonly asymmetricKeyDetails?: { modulusLength?: number; namedCurve?: string };
    export(options: { type: "spki"; format: "der" }): CertificateBuffer;
    export(options: { format: "jwk" }): Record<string, string>;
  }
  interface CertificateKeys {
    KeyObject: { new(): CertificateKey };
    createPublicKey(input: CertificateKey | { key: Uint8Array; type: "spki"; format: "der" }): CertificateKey;
  }
  interface Native {
    x509(op: "parse", data: Uint8Array): CertificateData;
    x509(op: "publicKey", data: Uint8Array): Uint8Array;
    x509(op: "checkHost" | "checkEmail" | "checkIP", data: Uint8Array, name: string, flags: number): string | undefined;
    x509(op: "checkIssued" | "verify", data: Uint8Array, other: Uint8Array): boolean;
  }
}

declare function __bunwasm_meta(meta: object, path: string): void;
declare function __bunwasm_dynamicImport(from: string): (specifier: unknown, options?: unknown) => Promise<unknown>;
declare namespace BunWasm {
  interface StackFrame { file: string; name: string; line: number; column: number; anonymousFunction?: boolean }
  interface InspectOptions {
    showHidden?: boolean; depth?: number | null; colors?: boolean; customInspect?: boolean;
    showProxy?: boolean; maxArrayLength?: number | null; maxStringLength?: number | null;
    breakLength?: number; compact?: boolean | number; sorted?: boolean | ((a: string, b: string) => number);
    getters?: boolean | "get" | "set"; numericSeparator?: boolean;
  }
  interface InspectFunction {
    (value: unknown, options?: InspectOptions): string;
    defaultOptions?: InspectOptions;
    colors?: Record<string, number[]>;
    styles?: Record<string, string>;
  }
  interface ConsoleInspector {
    nodeInspect: InspectFunction;
    parseStack(raw: unknown): StackFrame[];
    frameText(frame: StackFrame): string;
  }
  interface StackCallSite {
    getFileName(): string;
    getFunctionName(): string | null;
    getFunction(): unknown;
    getLineNumber(): number;
    getColumnNumber(): number;
    isNative(): boolean;
    isConstructor(): boolean;
    isToplevel(): boolean;
    isAsync(): boolean;
    isPromiseAll(): boolean;
    getPromiseIndex(): number | null;
  }
  interface Native {
    bunBuiltinNames(): string[];
    bunBuiltinSource(id: number): string | undefined;
    bunBuiltinHookName(id: number): string;
    /** Code, constructor, name, and the message with `{}` for each argument (empty when it takes more). */
    bunBuiltinError(id: number): [code: string, constructor: string, name: string, message: string] | undefined;
    evalScript(source: string, filename: string, firstLine?: number): (intrinsics: Record<string, unknown>) => unknown;
    evalBuiltin(source: string, filename: string, firstLine?: number): (intrinsics: Record<string, unknown>) => unknown;
    isPromise(value: unknown): boolean;
    isProxy(value: unknown): boolean;
    isModuleNamespaceObject?(value: unknown): boolean | undefined;
    isError(value: unknown): boolean;
    sourceGeneration(): number;
  }
  interface Internal {
    bunBuiltinGlobals: Record<string, unknown> & {
      Array: ArrayConstructor; Error: ErrorConstructor; Function: FunctionConstructor;
      Map: MapConstructor; Object: ObjectConstructor; Proxy: ProxyConstructor;
      RangeError: RangeErrorConstructor; Reflect: typeof Reflect; Set: SetConstructor;
      String: StringConstructor; Symbol: SymbolConstructor; TypeError: TypeErrorConstructor;
      SyntaxError: SyntaxErrorConstructor; Uint8Array: Uint8ArrayConstructor; URIError: URIErrorConstructor;
      promiseResolve<T>(value: T | PromiseLike<T>): Promise<Awaited<T>>;
    };
    builtin(name: "node:fs"): ShellFs;
    builtin(name: "node:os" | "node:crypto" | "node:zlib"): { readonly constants: object };
    builtin(name: string): unknown;
    defineHidden(target: object, values: object): void;
    hasNativeStackTrace: boolean;
    /** Whether the runtime makes the text of every error's stack, and not only of captured ones. */
    formatsEveryStack: boolean;
    displayName?(file: string | null, isEval: boolean): string | null;
    pathToFileHref(path: string): string;
    require(name: "caller_origin"): () => string | null;
    mappedCallSites: WeakSet<object>;
    /** Of the program's own source, before Bun's transpiler. */
    callSiteLocation(site: StackCallSite): { file: string; line: number; column: number };
    /** For an error that the runtime makes: keeps the program's frames when Error.stackTraceLimit is small. */
    withStackRoom<Made extends Error>(make: () => Made): Made;
    /** The program's limit when `error` was captured with more frames than that. */
    programStackLimit(error: object): number | undefined;
    formatCallSite(site: StackCallSite, keepIdentity?: boolean, anonymousFunction?: boolean): string;
    stackHeader(error: object): string;
    isRuntimeCallSite(site: StackCallSite): boolean;
    isNativeCallSite(site: StackCallSite): boolean;
    showRuntimeFrames(): boolean;
    /** Begins the names of the functions of the runtime that call the program in Safari's stack text, which has no file for it. */
    runtimeFrameMark: string;
    /** Bun's frame for its tick pass, printed in place of the runtime's own. */
    tickPassFrame: string;
    hotErrorStacks: WeakMap<object, string>;
    require(name: "inspect"): ConsoleInspector;
    require(name: "host_call_sites"): object;
  }
  interface ShellFs {
    readonly constants: object;
    appendFileSync(path: string, data: string): void;
  }
}

interface ErrorConstructor {
  captureStackTrace(target: object, constructorOpt?: Function): void;
  prepareStackTrace: ((target: object, raw: unknown) => unknown) | undefined;
}

declare namespace BunWasm {
  interface FormatTemporalValue {
    toString(options: { calendarName: string; timeZoneName: string }): string;
  }
  interface FormatInstant extends FormatTemporalValue {
    epochNanoseconds: bigint;
    toZonedDateTimeISO(offset: string): FormatTemporalValue;
  }
  interface Native {
    /** Serialized tagged graph from bunwasm-transpiler/src/data.rs. */
    parseData(bytes: Uint8Array, format: DataFormat): string;
  }
  interface Internal {
    require(name: "yaml_coercion"): (value: unknown) => unknown;
    require(name: "formats_limit"): { checkSize(input: { readonly byteLength: number }): void };
    require(name: "function_brands"): { isNativePlaceholder(value: Function): boolean };
    toUint8(value: ArrayBuffer | SharedArrayBuffer | ArrayBufferView): Uint8Array;
  }
}

// Runtime Blob is installed by web.js, with synchronous access to its stored bytes.
interface Blob { _bytes(): Uint8Array }

declare var Bun: {
  readonly stdin: { stream(): ReadableStream<Uint8Array<ArrayBuffer>> };
  inspect(value: unknown): string;
  stringWidth(value: string, options?: { ambiguousIsNarrow?: boolean; countAnsiEscapeCodes?: boolean }): number;
};
declare var Temporal: {
  Instant: { from(value: string): BunWasm.FormatInstant };
  PlainDate: { from(value: string): BunWasm.FormatTemporalValue };
  PlainDateTime: { from(value: string): BunWasm.FormatTemporalValue };
  PlainTime: { from(value: string): BunWasm.FormatTemporalValue };
  ZonedDateTime: { from(value: string): BunWasm.FormatTemporalValue };
};

declare namespace BunWasm {
  /** Exactly the values admitted by typeof callback === "function", with no argument validation. */
  type ProcessWriteCallback = Function;
  type ProcessCursorCallback = (error?: unknown) => void;
  interface ProcessWriter extends NodeEmitter {
    fd: number; writable: boolean; destroyed: boolean; isTTY?: boolean; columns?: number; rows?: number;
    _refreshSize?(): void;
    write(chunk: unknown, encoding?: unknown, callback?: unknown): boolean;
    end(chunk?: unknown, encoding?: unknown, callback?: unknown): ProcessWriter;
    readonly readable: boolean;
    cork(): void; uncork(): void; setDefaultEncoding(): ProcessWriter;
    destroy(error?: unknown): ProcessWriter; destroySoon(error?: unknown): ProcessWriter;
    _writableState: { ended: boolean };
  }
  /** What process.stdout and process.stderr have on a terminal, and nowhere else until node:tty is loaded. */
  interface ProcessTerminalWriter extends ProcessWriter {
    clearLine(direction: number, callback?: ProcessCursorCallback): boolean;
    clearScreenDown(callback?: ProcessCursorCallback): boolean;
    cursorTo(x?: number, y?: number | ProcessCursorCallback, callback?: ProcessCursorCallback): boolean;
    moveCursor(dx: number, dy: number, callback?: ProcessCursorCallback): boolean;
    getColorDepth(env?: unknown): number; hasColors(count?: unknown, env?: unknown): boolean; getWindowSize(): (number | undefined)[];
  }
  interface NodeReadable extends WorkerReadable {
    readonly destroyed: boolean;
    readonly readableLength: number;
    readonly readableEnded: boolean;
    readonly readableFlowing: boolean | null;
    readable: boolean;
    setEncoding(encoding: unknown): this;
    resume(): this; pause(): this;
    read(size?: number): string | BufferBytes | null;
    [Symbol.asyncIterator](): AsyncGenerator<string | BufferBytes>;
  }
  /** What reads a descriptor for everybody who has the stream (input_source.ts). */
  interface InputSource {
    readonly stream: ReadableStream<Uint8Array<ArrayBuffer>>;
    updateRef(isReferenced: boolean): void;
  }
  interface ProcessReader extends NodeReadable {
    fd: number; isTTY?: boolean; readable: boolean;
    isRaw?: boolean;
    setRawMode?(raw: boolean): ProcessReader;
    ref?(): ProcessReader; unref?(): ProcessReader;
    isPaused(): boolean;
    readonly _readableState: { reading: boolean };
    _undestroy(): void;
    [Symbol.asyncIterator](): AsyncGenerator<string | BufferBytes>;
  }
  interface ProcessWarningOptions { type?: unknown; code?: unknown }
  /** What process_warning.ts reads and writes on the process object. stderr is an accessor
   * defined after the process object is assembled. */
  interface WarningProcess {
    readonly pid: number;
    argv0?: string;
    execArgv: string[];
    env: Record<string, unknown>;
    readonly stderr?: { write(text: string): unknown };
    noDeprecation?: unknown;
    throwDeprecation?: unknown;
    traceDeprecation?: unknown;
    traceProcessWarnings?: unknown;
    emitWarning?: Function;
    on(event: string, listener: EventListener): unknown;
    removeListener(event: string, listener: EventListener): unknown;
    emit(event: string, value: unknown): boolean;
  }
  interface Native {
    readonly platformInfo: { version: string; revision: string; arch: string };
    /** Starts as strings; the process Proxy keeps every string-named value a string. */
    env(): Record<PropertyKey, unknown>;
    /** Dotenv text to name/value pairs in file order (util.parseEnv, process.loadEnvFile). */
    parseEnv(content: string): [string, string][];
    /** The size of the core's linear memory in bytes, where the core runs as wasm32. */
    linearMemoryBytes(): number;
    argv(): string[];
    execArgv(): string[];
    execPath(): string;
    chdir(path: string): void;
    nanoseconds(): number;
    isatty(fd: number): boolean;
    writeStdout(bytes: string | Uint8Array, throws?: boolean): void;
    writeStderr(bytes: string | Uint8Array, throws?: boolean): void;
    readStdin(): Uint8Array;
    memoryUsage(): { rss: number; heapTotal: number; heapUsed: number; external: number; arrayBuffers: number };
  }
  interface Internal {
    nextTick(callback: Function, ...args: unknown[]): void;
    fakeTimers?: { active: boolean; elapsedNanoseconds: number; timeOrigin?: number; installIntl(intl: Pick<typeof Intl, "DateTimeFormat">): void };
    emitExit(code: number): void;
    /** The uncaught exception handlers of bootstrap.js; true when one claimed the error. */
    /** An uncaught exception: the program's handlers get it, or it is printed and counted. */
    reportError(error: unknown): void;
    dispatchUncaught(error: unknown, isRejection: boolean): boolean;
    /**
     * Set just before the guest exits. Where native.exit unwinds with a throw (the browser
     * engine's ExitSignal), handlers that catch errors rethrow what they catch from then on.
     */
    exitStarted?: boolean;
    /** process.setUncaughtExceptionCaptureCallback's callback, while one is set. */
    uncaughtCapture?: UncaughtCapture;
    finalizeWorkerChildren?: () => void;
    traceExit(reason: string, code: number): void;
    getMainModule(): unknown;
    listenerChanged?: (target: object, name?: string | symbol) => void;
    require(name: "live_input"): {
      readonly CHUNK_BYTES: number;
      readonly FileKind: { readonly Pipe: number; readonly Regular: number; readonly Socket: number };
      kindOf(fd: number): number | undefined;
      readError(result: number, syscall?: string): Error & { errno?: number };
      takeInput(fd: number): Uint8Array<ArrayBuffer> | null | undefined;
      readiness(fd: number): Uint8Array;
      waitForInput(fd: number, deliver: (chunk: Uint8Array<ArrayBuffer> | null) => void, fail: (error: unknown) => void): () => void;
    };
    require(name: "input_source"): { open(fd: number): InputSource; standard(): InputSource };
    require(name: "terminal_streams"): object;
    require(name: "process_stdin"): () => ProcessReader;
    /** Gives process.stdout and process.stderr the prototype of `tty.WriteStream`. */
    adoptWriters(prototype: object): void;
    require(name: "console_lines"): (console: object) => AsyncGenerator<string>;
    require(name: "process_signals"): (process: NodeEmitter, names: ReadonlyMap<number, readonly string[]>, handled?: () => boolean) => () => boolean;
    /** Loading it installs the default 'warning' listener on the process global. */
    require(name: "process_warning"): {
      configure(process: WarningProcess, argv: readonly string[]): void;
      emitWarning(process: WarningProcess, warning: unknown, type?: unknown, code?: unknown, ctor?: unknown): void;
    };
    pumpSignals?: () => boolean;
    require(name: "process_binding"): (name: unknown, own: Record<string, () => unknown>) => unknown;
    require(name: "process_allowed_flags"): ReadonlySet<string>;
    require(name: "process_report"): (process: object) => object;
    require(name: "os_priority"): {
      getPriority(pid?: unknown): number;
      setPriority(pid?: unknown, priority?: unknown): void;
    };
    require(name: "process_ids"): {
      getuid(): number; geteuid(): number; getgid(): number; getegid(): number; getgroups(): number[];
      setuid(id: unknown): number; seteuid(id: unknown): number; setgid(id: unknown): number; setegid(id: unknown): number;
      setgroups(groups: unknown): number;
      initgroups(user: unknown, extraGroup: unknown): void;
    };
    require(name: "process_args"): {
      umask(mask: unknown): number;
      cpuUsage(usage: { user: number; system: number }, previous: unknown): { user: number; system: number };
    };
    require(name: "uv_errors"): {
      errorMap(): Map<number, [name: string, message: string]>;
      /** The name of a negative errno, or what libuv says of one that it does not know. */
      name(errno: unknown): string;
      binding(process: { pendingDeprecation?: boolean; emitWarning(message: string, type: string, code: string): void }): Record<string, unknown>;
      message(name: string): string | undefined;
    };
    /** The byte helper accepts arbitrary input and throws for unsupported shapes. */
    toUint8(value: unknown): Uint8Array;
  }
}

declare namespace BunWasm {
  type StreamGlobals = Pick<typeof globalThis,
    "ReadableStream" | "ReadableStreamDefaultReader" | "ReadableStreamBYOBReader" | "ReadableStreamBYOBRequest" |
    "ReadableByteStreamController" | "ReadableStreamDefaultController" | "WritableStream" | "WritableStreamDefaultWriter" |
    "WritableStreamDefaultController" | "TransformStream" | "TransformStreamDefaultController" |
    "ByteLengthQueuingStrategy" | "CountQueuingStrategy" | "TextEncoderStream" | "TextDecoderStream" |
    "CompressionStream" | "DecompressionStream">;
  interface CompressionStreamPair {
    readonly readable: ReadableStream<Uint8Array>;
    readonly writable: WritableStream<unknown>;
  }
  interface WebCompressionConstructor {
    new(format: unknown, options?: unknown): CompressionStreamPair;
    readonly prototype: object;
  }
  type CompressionAdapters = {
    CompressionStream: WebCompressionConstructor;
    DecompressionStream: WebCompressionConstructor;
  };
  interface Internal {
    require(name: "streams"): Omit<StreamGlobals, keyof CompressionAdapters> & CompressionAdapters;
    require(name: "compression_streams"): {
      create(Transform: typeof TransformStream, Readable?: typeof ReadableStream, Writable?: typeof WritableStream): CompressionAdapters;
      decode(body: ReadableStream<Uint8Array>, encoding: string | null | undefined): ReadableStream<Uint8Array>;
    };
    /** web.js validates arbitrary input and throws before returning bytes. */
    toUint8(value: unknown): Uint8Array;
  }
}

interface String { toWellFormed(): string; isWellFormed(): boolean }
