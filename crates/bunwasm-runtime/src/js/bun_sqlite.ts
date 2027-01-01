// bun:sqlite. A port of Bun's src/js/bun/sqlite.ts onto `native.sqlite`
// (src/sqlite.rs), which wraps a real SQLite compiled for WASI. Bun's C++
// statement class (JSSQLStatement.cpp) is split here: this file decides what
// to bind (named parameters, strict mode, BigInt ranges) and shapes results;
// the native side binds positional values, steps and builds rows.
(function (internal: BunWasm.Internal) {
  "use strict";
  const { Boolean } = internal.primordials;


  type DatabaseOptions = { readonly?: unknown; readwrite?: unknown; create?: unknown; strict?: unknown; safeIntegers?: unknown };
  type TransactionStatements = Record<"begin" | "commit" | "rollback" | "savepoint" | "release" | "rollbackTo", Statement>;
  type Controller = Record<"default" | "deferred" | "immediate" | "exclusive", TransactionStatements>;
  type Transaction<This, Args extends unknown[], Result> = ((this: This, ...args: Args) => Result) & {
    readonly default: Transaction<This, Args, Result>;
    readonly deferred: Transaction<This, Args, Result>;
    readonly immediate: Transaction<This, Args, Result>;
    readonly exclusive: Transaction<This, Args, Result>;
    readonly database: Database;
  };

  const sql = internal.native.sqlite;

  const kSafeIntegersFlag = 1 << 1;
  const kStrictFlag = 1 << 2;
  const kPrepareOwned = Symbol("prepareOwned");

  const defineProperties = Object.defineProperties;
  const hasOwn = (obj: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(obj, key);
  const isArray: (value: unknown) => value is unknown[] = Array.isArray;
  const isTypedArray: (value: unknown) => value is ArrayBufferView = ArrayBuffer.isView;

  const constants = {
    SQLITE_OPEN_READONLY: 0x00000001,
    SQLITE_OPEN_READWRITE: 0x00000002,
    SQLITE_OPEN_CREATE: 0x00000004,
    SQLITE_OPEN_DELETEONCLOSE: 0x00000008,
    SQLITE_OPEN_EXCLUSIVE: 0x00000010,
    SQLITE_OPEN_AUTOPROXY: 0x00000020,
    SQLITE_OPEN_URI: 0x00000040,
    SQLITE_OPEN_MEMORY: 0x00000080,
    SQLITE_OPEN_MAIN_DB: 0x00000100,
    SQLITE_OPEN_TEMP_DB: 0x00000200,
    SQLITE_OPEN_TRANSIENT_DB: 0x00000400,
    SQLITE_OPEN_MAIN_JOURNAL: 0x00000800,
    SQLITE_OPEN_TEMP_JOURNAL: 0x00001000,
    SQLITE_OPEN_SUBJOURNAL: 0x00002000,
    SQLITE_OPEN_SUPER_JOURNAL: 0x00004000,
    SQLITE_OPEN_NOMUTEX: 0x00008000,
    SQLITE_OPEN_FULLMUTEX: 0x00010000,
    SQLITE_OPEN_SHAREDCACHE: 0x00020000,
    SQLITE_OPEN_PRIVATECACHE: 0x00040000,
    SQLITE_OPEN_WAL: 0x00080000,
    SQLITE_OPEN_NOFOLLOW: 0x01000000,
    SQLITE_OPEN_EXRESCODE: 0x02000000,
    SQLITE_PREPARE_PERSISTENT: 0x01,
    SQLITE_PREPARE_NORMALIZE: 0x02,
    SQLITE_PREPARE_NO_VTAB: 0x04,

    SQLITE_DESERIALIZE_READONLY: 0x00000004,

    SQLITE_FCNTL_LOCKSTATE: 1,
    SQLITE_FCNTL_GET_LOCKPROXYFILE: 2,
    SQLITE_FCNTL_SET_LOCKPROXYFILE: 3,
    SQLITE_FCNTL_LAST_ERRNO: 4,
    SQLITE_FCNTL_SIZE_HINT: 5,
    SQLITE_FCNTL_CHUNK_SIZE: 6,
    SQLITE_FCNTL_FILE_POINTER: 7,
    SQLITE_FCNTL_SYNC_OMITTED: 8,
    SQLITE_FCNTL_WIN32_AV_RETRY: 9,
    SQLITE_FCNTL_PERSIST_WAL: 10,
    SQLITE_FCNTL_OVERWRITE: 11,
    SQLITE_FCNTL_VFSNAME: 12,
    SQLITE_FCNTL_POWERSAFE_OVERWRITE: 13,
    SQLITE_FCNTL_PRAGMA: 14,
    SQLITE_FCNTL_BUSYHANDLER: 15,
    SQLITE_FCNTL_TEMPFILENAME: 16,
    SQLITE_FCNTL_MMAP_SIZE: 18,
    SQLITE_FCNTL_TRACE: 19,
    SQLITE_FCNTL_HAS_MOVED: 20,
    SQLITE_FCNTL_SYNC: 21,
    SQLITE_FCNTL_COMMIT_PHASETWO: 22,
    SQLITE_FCNTL_WIN32_SET_HANDLE: 23,
    SQLITE_FCNTL_WAL_BLOCK: 24,
    SQLITE_FCNTL_ZIPVFS: 25,
    SQLITE_FCNTL_RBU: 26,
    SQLITE_FCNTL_VFS_POINTER: 27,
    SQLITE_FCNTL_JOURNAL_POINTER: 28,
    SQLITE_FCNTL_WIN32_GET_HANDLE: 29,
    SQLITE_FCNTL_PDB: 30,
    SQLITE_FCNTL_BEGIN_ATOMIC_WRITE: 31,
    SQLITE_FCNTL_COMMIT_ATOMIC_WRITE: 32,
    SQLITE_FCNTL_ROLLBACK_ATOMIC_WRITE: 33,
    SQLITE_FCNTL_LOCK_TIMEOUT: 34,
    SQLITE_FCNTL_DATA_VERSION: 35,
    SQLITE_FCNTL_SIZE_LIMIT: 36,
    SQLITE_FCNTL_CKPT_DONE: 37,
    SQLITE_FCNTL_RESERVE_BYTES: 38,
    SQLITE_FCNTL_CKPT_START: 39,
    SQLITE_FCNTL_EXTERNAL_READER: 40,
    SQLITE_FCNTL_CKSM_FILE: 41,
    SQLITE_FCNTL_RESET_CACHE: 42,
  };

  // Statements and databases nobody finalized or closed are released when
  // collected, like Bun's GC finalizers.
  const statementCleanup = new FinalizationRegistry<BunWasm.SQLiteStatementHandle>((id) => sql.release(id));
  const databaseCleanup = new FinalizationRegistry<BunWasm.SQLiteDatabaseHandle>((id) => sql.close(id, true));

  // --- binding ---------------------------------------------------------------

  // A JS value as something native.sqlite binds: null, boolean, number,
  // bigint, string or Uint8Array.
  function bindable(value: unknown): BunWasm.SQLiteBinding {
    if (value === undefined || value === null) return null;
    switch (typeof value) {
      case "boolean":
      case "number":
      case "string":
      case "bigint":
        return value;
      case "function":
      case "object":
      case "symbol":
      case "undefined":
        break;
    }
    if (value instanceof Uint8Array) return value;
    if (!isTypedArray(value) && !isAnyArrayBuffer(value)) {
      throw new TypeError("Binding expected string, TypedArray, boolean, number, bigint or null");
    }
    const buffer = isTypedArray(value) ? value.buffer : value;
    // A detached buffer binds as an empty blob. Its views throw when read.
    if (buffer.byteLength === 0) return new Uint8Array(0);
    return isTypedArray(value) ? new Uint8Array(buffer, value.byteOffset, value.byteLength) : new Uint8Array(buffer);
  }

  // `copy` keeps the bytes as they are now, for when reading the next value can run a getter.
  function append(values: BunWasm.SQLiteBinding[], value: unknown, safeIntegers: boolean, copy: boolean) {
    if (safeIntegers && typeof value === "bigint" && BigInt.asIntN(64, value) !== value) {
      // Only this failure also drops the values before it, as in Bun.
      values.length = 0;
      throw new RangeError(`BigInt value '${value}' is out of range`);
    }
    const bound = bindable(value);
    const copied = copy && bound instanceof Uint8Array && bound.byteLength > 0;
    values.push(copied ? new Uint8Array(bound) : bound);
  }

  // A parameter's key without its prefix ($, :, @). `?` and `?NNN` go by position.
  function bareKey(name: string | null, i: number) {
    return name === null || name.startsWith("?") ? i : name.slice(1);
  }

  // Bun names a missing parameter without its prefix, unless the statement also has numbered ones.
  function missing(names: readonly (string | null)[], i: number) {
    const name = names[i];
    if (name === null) return new Error(`Missing parameter "?${i + 1}"`);
    const numbered = names.some((other) => other !== null && /^(?:\?|.(?:0|[1-9][0-9]*)$)/.test(other));
    return new Error(`Missing parameter "${numbered ? name : name.slice(1)}"`);
  }

  // The parameter's value: strict mode tries the bare key first, otherwise the
  // exact name wins. Missing keys bind NULL, or throw in strict mode.
  function namedValue(target: Record<string | number, unknown>, names: readonly (string | null)[], i: number, strict: boolean) {
    const bare = bareKey(names[i], i);
    const exact = names[i] ?? bare;
    const first = strict ? bare : exact;
    const second = strict ? exact : bare;
    if (hasOwn(target, first)) return target[first];
    if (hasOwn(target, second)) return target[second];
    if (strict) throw missing(names, i);
    return null;
  }

  // Objects that are a value (one that cannot be bound unless it holds bytes),
  // not named parameters.
  const valueTags = new Set(
    ["Date", "RegExp", "Error", "Number", "String", "Boolean", "Map", "Set", "WeakMap", "WeakSet", "WeakRef", "Promise", "ArrayBuffer", "SharedArrayBuffer",
      "URL", "URLSearchParams", "Blob", "File", "FormData", "Headers", "Request", "Response"].map((name) => `[object ${name}]`),
  );

  function holdsNamedParameters(value: unknown): value is Record<string | number, unknown> {
    if (value === null || typeof value !== "object" || isTypedArray(value)) return false;
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) return true;
    return !valueTags.has(Object.prototype.toString.call(value));
  }

  // Adds a call's values to `values` in parameter order. Bun's calling convention: `(a, b)` and `([a, b])` bind
  // positionally, `({ $a })` by name. After a failure `values` holds what Bun would have bound until then.
  function readBindings(values: BunWasm.SQLiteBinding[], args: readonly unknown[], names: readonly (string | null)[], strict: boolean, safeIntegers: boolean) {
    const first = args[0];
    const listed = isArray(first);
    if (!listed && holdsNamedParameters(first)) {
      for (let i = 0; i < names.length; i++) append(values, namedValue(first, names, i, strict), safeIntegers, i + 1 < names.length);
      return;
    }
    const list = listed ? first : args;
    const count = list.length;
    if (count === 0) return;
    if (count !== names.length) throw new Error(`SQLite query expected ${names.length} values, received ${count}`);
    for (let i = 0; i < count; i++) append(values, list[i], safeIntegers, listed && i + 1 < count);
  }

  // --- Statement -------------------------------------------------------------

  class Statement {
    #id: BunWasm.SQLiteStatementHandle;
    // Keeps the Database (and so its connection) alive while this lives.
    // oxlint-disable-next-line no-unused-private-class-members -- Strong reference keeps the connection alive until the statement is collected.
    #db: Database;
    #names: (string | null)[];
    #strict: boolean;
    #safeIntegers: boolean;
    #proto: object | null = null;
    // Counts what took the statement's one cursor, so that an iterator notices. Raise it only right before a native
    // call that resets the statement: a replaced iterator leaves the reset, and with it the commit, to that call.
    #runs = 0;

    // `params` (from `db.prepare(sql, params)`) are bound right away.
    constructor(id: BunWasm.SQLiteStatementHandle, db: Database, internalFlags: number, params?: unknown) {
      this.#id = id;
      this.#db = db;
      this.#names = sql.paramNames(id);
      this.#strict = (internalFlags & kStrictFlag) !== 0;
      this.#safeIntegers = (internalFlags & kSafeIntegersFlag) !== 0;
      statementCleanup.register(this, id);
      if (params === undefined || params === null) return;
      // Bun drops a single value that doesn't fit: `texts.map(db.prepare, db)` passes the index.
      if (this.#names.length !== 1 && !isArray(params) && !holdsNamedParameters(params)) return;
      sql.bind(id, this.#read([params]));
    }

    #read(args: readonly unknown[]) {
      const values: BunWasm.SQLiteBinding[] = [];
      try {
        readBindings(values, args, this.#names, this.#strict, this.#safeIntegers);
      } catch (error) {
        // The next call without arguments must not reuse what an earlier call bound.
        this.#runs++;
        sql.bind(this.#id, values);
        throw error;
      }
      return values;
    }

    // Values to bind for a call's arguments, or undefined to keep the
    // previous bindings. Without parameters Bun ignores the arguments.
    #values(args: readonly unknown[]) {
      const values = args.length === 0 || this.#names.length === 0 ? undefined : this.#read(args);
      this.#runs++;
      return values;
    }

    #shape<Row extends BunWasm.SQLiteRow | null>(row: Row): Row {
      if (this.#proto !== null && row !== null) Object.setPrototypeOf(row, this.#proto);
      return row;
    }

    get(...args: unknown[]) {
      return this.#shape(sql.rows(this.#id, this.#values(args), 0, this.#safeIntegers));
    }

    all(...args: unknown[]) {
      const rows = sql.rows(this.#id, this.#values(args), 1, this.#safeIntegers);
      if (this.#proto !== null) for (const row of rows) this.#shape(row);
      return rows;
    }

    values(...args: unknown[]) {
      return sql.rows(this.#id, this.#values(args), 2, this.#safeIntegers);
    }

    raw(...args: unknown[]) {
      return sql.rows(this.#id, this.#values(args), 3, this.#safeIntegers);
    }

    run(...args: unknown[]) {
      const [changes, lastInsertRowid] = sql.run(this.#id, this.#values(args), this.#safeIntegers);
      return { changes, lastInsertRowid };
    }

    *iterate(...args: unknown[]) {
      const values = this.#values(args);
      const run = this.#runs;
      try {
        for (let row = sql.next(this.#id, values, true, this.#safeIntegers); row !== null; row = sql.next(this.#id, undefined, false, this.#safeIntegers)) {
          yield this.#shape(row);
          if (this.#runs !== run) {
            throw new Error("This iterator was invalidated: its statement was run again. Use db.prepare() to get a statement with a cursor of its own.");
          }
        }
      } finally {
        if (this.#runs === run) sql.reset(this.#id);
      }
    }

    *[Symbol.iterator]() {
      yield* this.iterate();
    }

    get isFinalized() {
      return sql.isFinalized(this.#id);
    }

    toJSON() {
      return {
        sql: this.toString(),
        isFinalized: this.isFinalized,
        paramsCount: this.paramsCount,
        columnNames: this.columnNames,
      };
    }

    get [Symbol.toStringTag]() {
      return `"${this.toString()}"`;
    }

    toString() {
      return sql.expandedSql(this.#id);
    }

    safeIntegers(updatedValue?: unknown) {
      if (updatedValue === undefined) return this.#safeIntegers;
      this.#safeIntegers = Boolean(updatedValue);
      return this;
    }

    as(ClassType: (abstract new (...args: never[]) => object) & { prototype: object | null }) {
      if (typeof ClassType !== "function") throw new TypeError("Expected class to be a constructor or undefined");
      this.#proto = ClassType.prototype;
      return this;
    }

    get columnNames() {
      return sql.columns(this.#id);
    }

    get columnTypes() {
      if (!sql.readOnly(this.#id)) {
        throw new Error("columnTypes is not available for non-read-only statements (INSERT, UPDATE, DELETE, etc.)");
      }
      this.#runs++;
      return sql.columnTypes(this.#id);
    }

    get declaredTypes() {
      return sql.declaredTypes(this.#id);
    }

    get paramsCount() {
      return this.#names.length;
    }

    finalize() {
      sql.finalize(this.#id);
    }

    [Symbol.dispose]() {
      if (!this.isFinalized) this.finalize();
    }
  }

  // --- Database --------------------------------------------------------------

  function absolutePath(filename: string) {
    if (filename.startsWith("/")) return filename;
    return internal.require("path").resolve(filename);
  }

  function isAnyArrayBuffer(value: unknown): value is ArrayBuffer | SharedArrayBuffer {
    if (value instanceof ArrayBuffer) return true;
    return typeof SharedArrayBuffer !== "undefined" && value instanceof SharedArrayBuffer;
  }

  const NO_CALLBACKS = "SQLite cannot call JavaScript here";

  function unsupported(what: string, why = "SQLite is compiled in and WASI has no dlopen") {
    return new Error(`${what} is not supported in bun.wasm (${why})`);
  }

  /** Taking a hook away is no work, as there is none. */
  function refuseHook(name: string, hook: unknown) {
    if (hook !== null && hook !== undefined) throw unsupported(`Database.${name}`, NO_CALLBACKS);
  }

  const cachedCount: unique symbol = Symbol.for("Bun.Database.cache.count");

  class Database {
    declare exec: Database["run"];
    #internalFlags = 0;
    #handle: BunWasm.SQLiteDatabaseHandle;
    #queryCache = new Map<string, Statement>();
    filename: string;

    constructor(filenameGiven?: unknown, options?: DatabaseOptions | number | null) {
      if (filenameGiven !== undefined && typeof filenameGiven !== "string") {
        if (!isTypedArray(filenameGiven)) {
          throw new TypeError(`Expected 'filename' to be a string, got '${typeof filenameGiven}'`);
        }
        let readonly = false;
        if (options && typeof options === "object") {
          if (options.strict) this.#internalFlags |= kStrictFlag;
          if (options.safeIntegers) this.#internalFlags |= kSafeIntegersFlag;
          readonly = Boolean(options.readonly);
        }
        this.#handle = sql.deserialize(filenameGiven, readonly);
        this.filename = ":memory:";
        databaseCleanup.register(this, this.#handle, this);
        return;
      }

      const filename = typeof filenameGiven === "string" ? filenameGiven.trim() : ":memory:";
      let flags = constants.SQLITE_OPEN_READWRITE | constants.SQLITE_OPEN_CREATE;
      if (typeof options === "object" && options) {
        flags = this.#flagsFromOptions(options);
      } else if (typeof options === "number") {
        flags = options;
      }

      const anonymous = filename === "" || filename === ":memory:";
      if (anonymous && (flags & constants.SQLITE_OPEN_READONLY) !== 0) {
        throw new Error("Cannot open an anonymous database in read-only mode.");
      }

      this.#handle = sql.open(anonymous ? ":memory:" : absolutePath(filename), flags);
      this.filename = filename;
      databaseCleanup.register(this, this.#handle, this);
    }

    #flagsFromOptions(options: DatabaseOptions) {
      let flags = 0;
      if (options.readonly) flags = constants.SQLITE_OPEN_READONLY;
      if ("readOnly" in options) throw new TypeError('Misspelled option "readOnly" should be "readonly"');
      if (options.create) flags = constants.SQLITE_OPEN_READWRITE | constants.SQLITE_OPEN_CREATE;
      if (options.readwrite) flags |= constants.SQLITE_OPEN_READWRITE;
      if (!("strict" in options) && !("safeIntegers" in options)) return flags;
      if (options.safeIntegers) this.#internalFlags |= kSafeIntegersFlag;
      if (options.strict) this.#internalFlags |= kStrictFlag;
      // Only strict/safeIntegers given: open read-write as by default.
      if (flags === 0) flags = constants.SQLITE_OPEN_READWRITE | constants.SQLITE_OPEN_CREATE;
      return flags;
    }

    get handle() {
      return this.#handle;
    }

    get inTransaction() {
      return sql.inTransaction(this.#handle);
    }

    static open(filename?: unknown, options?: DatabaseOptions | number | null) {
      return new Database(filename, options);
    }

    function(name: string) {
      throw unsupported(`Database.function (${name})`, NO_CALLBACKS);
    }

    aggregate(name: string) {
      throw unsupported(`Database.aggregate (${name})`, NO_CALLBACKS);
    }

    get onInsert() { return null; }
    set onInsert(hook: unknown) { refuseHook("onInsert", hook); }
    get onUpdate() { return null; }
    set onUpdate(hook: unknown) { refuseHook("onUpdate", hook); }
    get onDelete() { return null; }
    set onDelete(hook: unknown) { refuseHook("onDelete", hook); }

    loadExtension() {
      throw new Error("This build of sqlite3 does not support dynamic extension loading");
    }

    serialize(optionalName?: string) {
      const bytes = sql.serialize(this.#handle, optionalName || "main");
      return internal.require("buffer").Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }

    static deserialize(serialized: unknown, options: unknown = false) {
      const bytes = isAnyArrayBuffer(serialized) ? new Uint8Array(serialized) : serialized;
      if (typeof options === "boolean") return new Database(bytes, { readonly: options });
      if (options && typeof options === "object") return new Database(bytes, options);
      return new Database(bytes, 0);
    }

    [Symbol.dispose]() {
      this.close(true);
    }

    static setCustomSQLite() {
      throw unsupported("Database.setCustomSQLite");
    }

    fileControl() {
      throw unsupported("Database.fileControl");
    }

    close(throwOnError: unknown = false) {
      // Native close finalizes the statements the database owns (query cache
      // and transaction controller).
      this.#queryCache.clear();
      controllers.delete(this);
      databaseCleanup.unregister(this);
      sql.close(this.#handle, Boolean(throwOnError));
    }

    clearQueryCache() {
      for (const stmt of this.#queryCache.values()) stmt.finalize();
      this.#queryCache.clear();
    }

    run(query: unknown, ...params: unknown[]) {
      const strict = (this.#internalFlags & kStrictFlag) !== 0;
      const safeIntegers = (this.#internalFlags & kSafeIntegersFlag) !== 0;
      const text = String(query);
      // Bind to the first statement's parameters (by their names).
      const names = params.length > 0 ? sql.firstParamNames(this.#handle, text) : null;
      const values: BunWasm.SQLiteBinding[] | null = names === null ? null : [];
      if (names !== null && values !== null) readBindings(values, params, names, strict, safeIntegers);
      const [changes, lastInsertRowid] = sql.exec(this.#handle, text, values, safeIntegers);
      return { changes, lastInsertRowid };
    }

    prepare(query: unknown, params?: unknown, flags = 0) {
      return new Statement(sql.prepare(this.#handle, String(query), flags || 0, false), this, this.#internalFlags, params);
    }

    [kPrepareOwned](query: string, flags: number) {
      return new Statement(sql.prepare(this.#handle, query, flags, true), this, this.#internalFlags);
    }

    static MAX_QUERY_CACHE_SIZE = 20;

    get [cachedCount]() {
      return this.#queryCache.size;
    }

    query(query: unknown) {
      if (typeof query !== "string") {
        throw new TypeError(`Expected 'query' to be a string, got '${typeof query}'`);
      }
      if (query.length === 0) throw new Error("SQL query cannot be empty.");

      const cache = this.#queryCache;
      let stmt = cache.get(query);
      if (stmt !== undefined) {
        // LRU: re-insert so the most recently used key is last.
        cache.delete(query);
        if (stmt.isFinalized) stmt = this[kPrepareOwned](query, constants.SQLITE_PREPARE_PERSISTENT);
        cache.set(query, stmt);
        return stmt;
      }

      stmt = this[kPrepareOwned](query, constants.SQLITE_PREPARE_PERSISTENT);
      const max = Database.MAX_QUERY_CACHE_SIZE;
      if (max <= 0) return stmt;
      // Evicted statements stay usable; close() still finalizes them.
      if (cache.size >= max) cache.delete(cache.keys().next().value!);
      cache.set(query, stmt);
      return stmt;
    }

    // Transactions follow better-sqlite3's lib/methods/transaction.js, as in Bun.
    transaction<This, Args extends unknown[], Result>(fn: (this: This, ...args: Args) => Result, self?: unknown) {
      if (typeof fn !== "function") throw new TypeError("Expected first argument to be a function");

      const controller = getController(this, self);
      const properties = {
        default: { value: wrapTransaction(fn, this, controller.default) },
        deferred: { value: wrapTransaction(fn, this, controller.deferred) },
        immediate: { value: wrapTransaction(fn, this, controller.immediate) },
        exclusive: { value: wrapTransaction(fn, this, controller.exclusive) },
        database: { value: this, enumerable: true },
      };

      defineProperties(properties.default.value, properties);
      defineProperties(properties.deferred.value, properties);
      defineProperties(properties.immediate.value, properties);
      defineProperties(properties.exclusive.value, properties);
      return properties.default.value as Transaction<This, Args, Result>;
    }
  }

  Database.prototype.exec = Database.prototype.run;

  const controllers = new WeakMap<Database, Controller>();

  // The database's cached transaction statements.
  function getController(db: Database, _self?: unknown): Controller;
  function getController(db: Database) {
    const existing = controllers.get(db);
    if (existing) return existing;
    const shared = {
      commit: db[kPrepareOwned]("COMMIT", 0),
      rollback: db[kPrepareOwned]("ROLLBACK", 0),
      savepoint: db[kPrepareOwned]("SAVEPOINT `\t_bs3.\t`", 0),
      release: db[kPrepareOwned]("RELEASE `\t_bs3.\t`", 0),
      rollbackTo: db[kPrepareOwned]("ROLLBACK TO `\t_bs3.\t`", 0),
    };
    const controller = {
      default: Object.assign({ begin: db[kPrepareOwned]("BEGIN", 0) }, shared),
      deferred: Object.assign({ begin: db[kPrepareOwned]("BEGIN DEFERRED", 0) }, shared),
      immediate: Object.assign({ begin: db[kPrepareOwned]("BEGIN IMMEDIATE", 0) }, shared),
      exclusive: Object.assign({ begin: db[kPrepareOwned]("BEGIN EXCLUSIVE", 0) }, shared),
    };
    controllers.set(db, controller);
    return controller;
  }

  // A transaction function: BEGIN/COMMIT at the top level, a savepoint when
  // nested, and a rollback when `fn` throws.
  function wrapTransaction<This, Args extends unknown[], Result>(fn: (this: This, ...args: Args) => Result, db: Database, { begin, commit, rollback, savepoint, release, rollbackTo }: TransactionStatements) {
    return function transaction(this: This, ...args: Args) {
      const nested = db.inTransaction;
      const before = nested ? savepoint : begin;
      const after = nested ? release : commit;
      const undo = nested ? rollbackTo : rollback;
      try {
        before.run();
        const result = fn.apply(this, args);
        after.run();
        return result;
      } catch (ex) {
        if (db.inTransaction) {
          undo.run();
          if (undo !== rollback) after.run();
        }
        throw ex;
      }
    };
  }

  // Never thrown itself (errors from SQLite are plain Errors named
  // "SQLiteError"); `instanceof` checks the name.
  class SQLiteError extends Error {
    static [Symbol.hasInstance](instance: { name?: unknown } | null | undefined) {
      return instance?.name === "SQLiteError";
    }

    constructor() {
      super();
      throw new Error("SQLiteError can only be constructed by bun:sqlite");
    }
  }

  return {
    __esModule: true,
    Database,
    Statement,
    constants,
    default: Database,
    SQLiteError,
  };
});
