// node:sqlite over `native.sqlite` (src/sqlite.rs, src/sqlite/node.rs). Its behaviour and its messages are
// those of Bun's NodeSqlite.cpp (docs/bun-patches/node-sqlite.md).
(function (internal: BunWasm.Internal) {
  "use strict";
  type Row = Record<string, unknown> | unknown[];
  type Flag = "readBigInts" | "returnArrays" | "allowBareNamedParameters" | "allowUnknownNamedParameters";
  type StatementOptions = Record<Flag, boolean>;
  type Handle = BunWasm.SQLiteDatabaseHandle;
  type StatementHandle = BunWasm.SQLiteStatementHandle;
  const sql = internal.native.sqlite;
  const { thrower } = internal.require("unsupported");
  const { FinalizationRegistry, objectEntries } = internal.primordials;

  const Open = { ReadOnly: 0x1, ReadWrite: 0x2, Create: 0x4, Uri: 0x40 } as const;
  const Config = { Defensive: 1010, DoubleQuotesInQueries: 1013, DoubleQuotesInSchema: 1014, ForeignKeys: 1002 } as const;
  const Result = { Ok: 0, Busy: 5, Locked: 6, Range: 25, Done: 101 } as const;
  const LimitIds: Record<string, number> = {
    length: 0, sqlLength: 1, column: 2, exprDepth: 3, compoundSelect: 4, vdbeOp: 5, functionArg: 6, attach: 7,
    likePatternLength: 8, variableNumber: 9, triggerDepth: 10,
  };
  const READ_LIMIT = -1;
  /** A form of `sql.rows` (src/sqlite.rs): each row is the array of its values. */
  const ROWS_AS_ARRAYS = 2;
  const PERSISTENT = 1;
  const INT32_MIN = -(2 ** 31);
  const INT32_MAX = 2 ** 31 - 1;
  const NO_STATEMENT = 0;
  const DEFAULT_SCHEMA = "main";
  const DEFAULT_RATE = 100;
  const DEFAULT_TAGS = 1000;
  const LOCKED_RETRY_MS = 25;
  const FLAGS: readonly Flag[] = ["readBigInts", "returnArrays", "allowBareNamedParameters", "allowUnknownNamedParameters"];
  const NO_CALLBACKS = "SQLite's code cannot call back into JavaScript here";
  const NO_SESSIONS = "the bundled SQLite is built without its session extension";
  const INTERNAL = Symbol("sqlite");

  const constants = Object.create(null) as Record<string, number>;
  const values = {
    SQLITE_CHANGESET_OMIT: 0, SQLITE_CHANGESET_REPLACE: 1, SQLITE_CHANGESET_ABORT: 2, SQLITE_CHANGESET_DATA: 1,
    SQLITE_CHANGESET_NOTFOUND: 2, SQLITE_CHANGESET_CONFLICT: 3, SQLITE_CHANGESET_CONSTRAINT: 4, SQLITE_CHANGESET_FOREIGN_KEY: 5,
    SQLITE_OK: 0, SQLITE_DENY: 1, SQLITE_IGNORE: 2, SQLITE_CREATE_INDEX: 1, SQLITE_CREATE_TABLE: 2, SQLITE_CREATE_TEMP_INDEX: 3,
    SQLITE_CREATE_TEMP_TABLE: 4, SQLITE_CREATE_TEMP_TRIGGER: 5, SQLITE_CREATE_TEMP_VIEW: 6, SQLITE_CREATE_TRIGGER: 7,
    SQLITE_CREATE_VIEW: 8, SQLITE_DELETE: 9, SQLITE_DROP_INDEX: 10, SQLITE_DROP_TABLE: 11, SQLITE_DROP_TEMP_INDEX: 12,
    SQLITE_DROP_TEMP_TABLE: 13, SQLITE_DROP_TEMP_TRIGGER: 14, SQLITE_DROP_TEMP_VIEW: 15, SQLITE_DROP_TRIGGER: 16,
    SQLITE_DROP_VIEW: 17, SQLITE_INSERT: 18, SQLITE_PRAGMA: 19, SQLITE_READ: 20, SQLITE_SELECT: 21, SQLITE_TRANSACTION: 22,
    SQLITE_UPDATE: 23, SQLITE_ATTACH: 24, SQLITE_DETACH: 25, SQLITE_ALTER_TABLE: 26, SQLITE_REINDEX: 27, SQLITE_ANALYZE: 28,
    SQLITE_CREATE_VTABLE: 29, SQLITE_DROP_VTABLE: 30, SQLITE_FUNCTION: 31, SQLITE_SAVEPOINT: 32, SQLITE_COPY: 0, SQLITE_RECURSIVE: 33,  };
  for (const [name, value] of objectEntries(values)) Object.defineProperty(constants, name, { value, enumerable: true });

  // --- errors ----------------------------------------------------------------

  const coded = <Kind extends Error>(error: Kind, code: string) => Object.assign(error, { code });
  const stateError = (message: string) => coded(new Error(message), "ERR_INVALID_STATE");
  const typeError = (message: string, code = "ERR_INVALID_ARG_TYPE") => coded(new TypeError(message), code);
  const argumentError = (name: string, kind: string) => typeError(`The "${name}" argument must be ${kind}.`);
  const sqliteError = (errcode: number, message = sql.errorText(errcode)) =>
    Object.assign(coded(new Error(message), "ERR_SQLITE_ERROR"), { errcode, errstr: sql.errorText(errcode) });

  /** Runs a native call; an SQLite error comes out as Node's. */
  function call<Value>(run: () => Value): Value {
    try {
      return run();
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "SQLiteError") throw error;
      throw sqliteError((error as Error & { errno: number }).errno, error.message);
    }
  }

  // --- arguments -------------------------------------------------------------

  const isInt32 = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= INT32_MIN && (value as number) <= INT32_MAX;

  function optionsOf(value: unknown): Record<string, unknown> {
    if (!isObject(value)) throw argumentError("options", "an object");
    return value;
  }

  function isObject(value: unknown): value is Record<string, unknown> {
    return (typeof value === "object" && value !== null) || typeof value === "function";
  }

  function flagOf(options: Record<string, unknown>, name: string, fallback: boolean): boolean {
    const value = options[name];
    if (value === undefined) return fallback;
    if (typeof value !== "boolean") throw argumentError(`options.${name}`, "a boolean");
    return value;
  }

  function nameOf(value: unknown, label: string): string {
    if (value === undefined) return DEFAULT_SCHEMA;
    if (typeof value !== "string") throw argumentError(label, "a string");
    return value;
  }

  const pathError = () => argumentError("path", "a string, Uint8Array, or URL without null bytes");

  function pathText(value: unknown): string {
    if (typeof value === "string") return value;
    if (value instanceof Uint8Array) return pathOfBytes(value);
    if (!isObject(value) || typeof value.href !== "string") throw pathError();
    if (!value.href.startsWith("file:")) throw typeError("The URL must be of scheme file:", "ERR_INVALID_URL_SCHEME");
    return value.href;
  }

  function pathOfBytes(bytes: Uint8Array): string {
    if (bytes.includes(0)) throw pathError();
    try {
      return new internal.web.TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      throw typeError('The "path" argument must be a Uint8Array containing a valid UTF-8 byte sequence.', "ERR_INVALID_ARG_VALUE");
    }
  }

  function databasePath(value: unknown): string {
    const path = pathText(value);
    if (path.includes("\0")) throw pathError();
    return path;
  }

  function initialLimits(value: unknown): [id: number, limit: number][] {
    if (value === undefined) return [];
    if (!isObject(value)) throw argumentError("options.limits", "an object");
    const given = Object.keys(LimitIds).filter(name => value[name] !== undefined);
    return given.map(name => [LimitIds[name]!, limitOption(name, value[name])]);
  }

  function limitOption(name: string, value: unknown): number {
    if (!isInt32(value)) throw argumentError(`options.limits.${name}`, "an integer");
    if (value < 0) throw coded(new RangeError(`The "options.limits.${name}" argument must be non-negative.`), "ERR_OUT_OF_RANGE");
    return value;
  }

  function timeoutOption(value: unknown): number {
    if (value === undefined) return 0;
    if (!isInt32(value)) throw argumentError("options.timeout", "an integer");
    return value;
  }

  function settingsOf(options: Record<string, unknown>) {
    return {
      readOnly: flagOf(options, "readOnly", false),
      foreignKeys: flagOf(options, "enableForeignKeyConstraints", true),
      doubleQuotes: flagOf(options, "enableDoubleQuotedStringLiterals", false),
      allowExtension: flagOf(options, "allowExtension", false),
      statements: statementOptions(options, { readBigInts: false, returnArrays: false, allowBareNamedParameters: true, allowUnknownNamedParameters: false }),
      defensive: flagOf(options, "defensive", true),
      limits: initialLimits(options.limits),
      timeout: timeoutOption(options.timeout),
    };
  }

  function statementOptions(options: Record<string, unknown>, fallback: StatementOptions): StatementOptions {
    return Object.fromEntries(FLAGS.map(name => [name, flagOf(options, name, fallback[name])])) as StatementOptions;
  }

  // --- values ----------------------------------------------------------------

  function bindable(value: unknown, index: number): BunWasm.SQLiteBinding {
    if (value === null || typeof value === "number" || typeof value === "string") return value;
    if (typeof value === "bigint") return bindableBigInt(value);
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    throw typeError(`Provided value cannot be bound to SQLite parameter ${index}.`);
  }

  function bindableBigInt(value: bigint): bigint {
    if (BigInt.asIntN(64, value) !== value) throw typeError("BigInt value is too large to bind.", "ERR_INVALID_ARG_VALUE");
    return value;
  }

  function readInteger(value: bigint): number {
    const number = Number(value);
    if (Number.isSafeInteger(number)) return number;
    throw coded(new RangeError(`Value is too large to be represented as a JavaScript number: ${value}`), "ERR_OUT_OF_RANGE");
  }

  // --- statements ------------------------------------------------------------

  const statementCleanup = new FinalizationRegistry<StatementHandle>(id => sql.release(id));
  const databaseCleanup = new FinalizationRegistry<Handle>(id => sql.close(id, true));

  class StatementSync {
    declare readonly sourceSQL: string;
    declare readonly expandedSQL: string;
    #id: StatementHandle | typeof NO_STATEMENT;
    #database: DatabaseSync;
    #source: string;
    #options: StatementOptions;
    #names: readonly (string | null)[] = [];
    #bare: Map<string, number> | undefined;
    /** Counts the runs, so an iterator knows that a later run took the statement from it. */
    #runs = 0;

    constructor(key?: typeof INTERNAL, database?: DatabaseSync, id?: StatementHandle | typeof NO_STATEMENT, source?: string, options?: StatementOptions) {
      if (key !== INTERNAL) throw typeError("Illegal constructor", "ERR_ILLEGAL_CONSTRUCTOR");
      this.#database = database!;
      this.#id = id!;
      this.#source = source!;
      this.#options = { ...options! };
      ownGetters(this, { sourceSQL: () => this.#text(() => this.#source), expandedSQL: () => this.#text(handle => sql.expandedSql(handle)) });
      if (this.#id === NO_STATEMENT) return;
      this.#names = sql.paramNames(this.#id);
      statementCleanup.register(this, this.#id);
    }

    #text(read: (handle: StatementHandle) => string): string {
      return read(this.#live());
    }

    #live(): StatementHandle {
      if (this.#id === NO_STATEMENT || !this.#database.isOpen || sql.isFinalized(this.#id)) throw stateError("statement has been finalized");
      return this.#id;
    }

    #start(args: readonly unknown[]): { handle: StatementHandle; values: readonly BunWasm.SQLiteBinding[] } {
      const handle = this.#live();
      this.#runs += 1;
      const values: BunWasm.SQLiteBinding[] = this.#names.map(() => null);
      try {
        this.#fill(values, args);
      } catch (error) {
        // The statement keeps what was bound before the bad value.
        call(() => sql.bind(handle, values));
        throw error;
      }
      return { handle, values };
    }

    #fill(bound: BunWasm.SQLiteBinding[], args: readonly unknown[]) {
      const named = isObject(args[0]) && !ArrayBuffer.isView(args[0]);
      if (named) this.#bindNamed(bound, args[0] as Record<string, unknown>);
      const isPositional = (index: number) => !this.#names[index] || this.#names[index]!.startsWith("?");
      let index = 0;
      for (const value of named ? args.slice(1) : args) {
        while (!isPositional(index)) index += 1;
        const checked = bindable(value, index + 1);
        if (index >= bound.length) throw sqliteError(Result.Range);
        bound[index] = checked;
        index += 1;
      }
    }

    #bindNamed(bound: BunWasm.SQLiteBinding[], named: Record<string, unknown>) {
      if (this.#options.allowBareNamedParameters) this.#bare ??= bareNames(this.#names);
      for (const key of Object.keys(named)) {
        const index = this.#indexOf(key);
        if (index !== undefined) bound[index] = bindable(named[key], index + 1);
        else if (!this.#options.allowUnknownNamedParameters) throw stateError(`Unknown named parameter '${key}'`);
      }
    }

    #indexOf(key: string): number | undefined {
      const index = this.#names.indexOf(key);
      if (index >= 0) return index;
      return this.#options.allowBareNamedParameters ? this.#bare?.get(key) : undefined;
    }

    #row(handle: StatementHandle, row: readonly unknown[], names = sql.columns(handle)): Row {
      const { readBigInts, returnArrays } = this.#options;
      const read = readBigInts ? row : row.map(value => typeof value === "bigint" ? readInteger(value) : value);
      if (returnArrays) return read.slice();
      const result = Object.create(null) as Record<string, unknown>;
      names.forEach((name, index) => { result[name] = read[index]; });
      return result;
    }

    run(...args: unknown[]) {
      const { handle, values } = this.#start(args);
      const [changes, lastInsertRowid] = call(() => sql.runNode(handle, values));
      if (this.#options.readBigInts) return { changes, lastInsertRowid };
      return { changes: Number(changes), lastInsertRowid: Number(lastInsertRowid) };
    }

    get(...args: unknown[]): Row | undefined {
      const { handle, values } = this.#start(args);
      const row = call(() => sql.nextRow(handle, values, true));
      if (row === null) return undefined;
      try {
        return row.length === 0 ? undefined : this.#row(handle, row);
      } finally {
        sql.reset(handle);
      }
    }

    all(...args: unknown[]): Row[] {
      const { handle, values } = this.#start(args);
      const rows = call(() => sql.rows(handle, values, ROWS_AS_ARRAYS, true)) ?? [];
      const names = sql.columns(handle);
      return rows.map(row => this.#row(handle, row, names));
    }

    iterate(...args: unknown[]) {
      const { handle, values } = this.#start(args);
      const run = this.#runs;
      const owns = () => run === this.#runs;
      let first = true;
      const next = (): Row | null => {
        this.#live();
        if (!owns()) throw stateError("iterator was invalidated");
        const row = call(() => sql.nextRow(handle, values, first));
        first = false;
        return row === null ? null : this.#row(handle, row);
      };
      const stop = () => {
        if (owns() && this.#database.isOpen) sql.reset(handle);
      };
      return new StatementSyncIterator(next, stop);
    }

    columns(): Record<string, string | null>[] {
      return sql.columnOrigins(this.#live()).map(([column, database, name, table, type]) =>
        Object.assign(Object.create(null), { column, database, name, table, type }));
    }

    #set(flag: Flag, value: unknown, label: string = flag) {
      this.#live();
      if (typeof value !== "boolean") throw argumentError(label, "a boolean");
      this.#options[flag] = value;
    }

    setReadBigInts(enabled: unknown) { this.#set("readBigInts", enabled); }
    setReturnArrays(enabled: unknown) { this.#set("returnArrays", enabled); }
    setAllowBareNamedParameters(enabled: unknown) { this.#set("allowBareNamedParameters", enabled); }
    setAllowUnknownNamedParameters(enabled: unknown) { this.#set("allowUnknownNamedParameters", enabled, "enabled"); }
  }

  function bareNames(names: readonly (string | null)[]): Map<string, number> {
    const bare = new Map<string, number>();
    names.forEach((name, index) => {
      if (!name) return;
      const key = name.slice(1);
      const other = bare.get(key);
      if (other !== undefined) throw stateError(`Cannot create bare named parameter '${key}' because of conflicting names '${names[other]}' and '${name}'.`);
      bare.set(key, index);
    });
    return bare;
  }

  const IteratorPrototype = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())) as object;
  const iteratorResult = (done: boolean, value: unknown) => Object.assign(Object.create(null), { done, value });

  class StatementSyncIterator {
    #next: () => Row | null;
    #stop: () => void;
    #done = false;
    constructor(next: () => Row | null, stop: () => void) {
      this.#next = next;
      this.#stop = stop;
    }
    next() {
      if (this.#done) return iteratorResult(true, null);
      // A failed step ends the iterator: it would start over otherwise.
      this.#done = true;
      const row = this.#next();
      this.#done = row === null;
      return iteratorResult(this.#done, row);
    }
    return() {
      if (!this.#done) this.#stop();
      this.#done = true;
      return iteratorResult(true, null);
    }
  }
  Object.setPrototypeOf(StatementSyncIterator.prototype, IteratorPrototype);

  // --- databases -------------------------------------------------------------

  let handleOf: (database: DatabaseSync) => Handle;

  class DatabaseSync {
    declare readonly isOpen: boolean;
    declare readonly isTransaction: boolean;
    declare readonly limits: object;
    #handle: Handle | undefined;
    #path: string;
    #settings: ReturnType<typeof settingsOf>;
    #limits: object | undefined;
    #extensions = false;

    static {
      handleOf = database => database.#live();
    }

    constructor(path: unknown, ...rest: unknown[]) {
      this.#path = databasePath(path);
      const options = rest.length > 0 ? optionsOf(rest[0]) : {};
      const open = flagOf(options, "open", true);
      this.#settings = settingsOf(options);
      ownGetters(this, {
        isOpen: () => this.#handle !== undefined,
        isTransaction: () => sql.inTransaction(this.#live()),
        limits: () => this.#limits ??= limitsOf(this),
      });
      Object.defineProperty(this, Symbol.for("sqlite-type"), { value: "node:sqlite", writable: true, enumerable: true, configurable: true });
      this.#extensions = this.#settings.allowExtension;
      if (open) this.open();
    }

    #live(): Handle {
      if (this.#handle === undefined) throw stateError("database is not open");
      return this.#handle;
    }

    open() {
      if (this.#handle !== undefined) throw stateError("database is already open");
      const settings = this.#settings;
      const access = settings.readOnly ? Open.ReadOnly : Open.ReadWrite | Open.Create;
      const handle = call(() => sql.open(this.#path, Open.Uri | access));
      sql.configure(handle, Config.DoubleQuotesInQueries, Number(settings.doubleQuotes));
      sql.configure(handle, Config.DoubleQuotesInSchema, Number(settings.doubleQuotes));
      sql.configure(handle, Config.ForeignKeys, Number(settings.foreignKeys));
      sql.configure(handle, Config.Defensive, Number(settings.defensive));
      for (const [id, limit] of settings.limits) sql.limit(handle, id, limit);
      sql.busyTimeout(handle, settings.timeout);
      databaseCleanup.register(this, handle, this);
      this.#handle = handle;
    }

    close() {
      const handle = this.#live();
      this.#handle = undefined;
      databaseCleanup.unregister(this);
      sql.close(handle, true);
    }

    [Symbol.dispose]() {
      if (this.#handle !== undefined) this.close();
    }

    exec(text: unknown) {
      const handle = this.#live();
      if (typeof text !== "string") throw argumentError("sql", "a string");
      call(() => sql.script(handle, text));
    }

    prepare(text: unknown, options?: unknown) {
      this.#live();
      if (typeof text !== "string") throw argumentError("sql", "a string");
      const chosen = options === undefined ? this.#settings.statements : statementOptions(optionsOf(options), this.#settings.statements);
      return prepare(this, text, chosen, 0);
    }

    location(dbName?: unknown): string | null {
      const handle = this.#live();
      return sql.fileName(handle, nameOf(dbName, "dbName"));
    }

    enableDefensive(active: unknown) {
      const handle = this.#live();
      if (typeof active !== "boolean") throw argumentError("active", "a boolean");
      call(() => sql.configure(handle, Config.Defensive, Number(active)));
    }

    enableLoadExtension(allow: unknown) {
      this.#live();
      if (typeof allow !== "boolean") throw argumentError("allow", "a boolean");
      if (allow && !this.#settings.allowExtension) throw stateError("Cannot enable extension loading because it was disabled at database creation.");
      this.#extensions = allow;
    }

    loadExtension(path: unknown, _entryPoint?: unknown) {
      this.#live();
      if (!this.#settings.allowExtension || !this.#extensions) throw stateError("extension loading is not allowed");
      if (typeof path !== "string") throw argumentError("path", "a string");
      throw coded(new Error("A browser cannot load a native library."), "ERR_LOAD_SQLITE_EXTENSION");
    }

    serialize(dbName?: unknown): Uint8Array {
      const handle = this.#live();
      const schema = nameOf(dbName, "dbName");
      return call(() => sql.image(handle, schema));
    }

    deserialize(buffer: unknown, options?: unknown) {
      const handle = this.#live();
      if (!(buffer instanceof Uint8Array)) throw argumentError("buffer", "a Uint8Array");
      if (buffer.length === 0) throw typeError('The "buffer" argument must not be empty.', "ERR_INVALID_ARG_VALUE");
      const schema = nameOf(options === undefined ? undefined : optionsOf(options).dbName, "options.dbName");
      call(() => sql.replace(handle, schema, buffer));
    }

    createTagStore(capacity?: unknown) {
      this.#live();
      // Node hands the number on as an unsigned size, so a negative one has no end.
      const size = typeof capacity === "number" ? capacity | 0 : DEFAULT_TAGS;
      return new SQLTagStore(INTERNAL, this, size, this.#settings.statements);
    }

    declare function: (name: string, options: unknown, run?: unknown) => never;
    declare aggregate: (name: string, options: unknown) => never;
    declare setAuthorizer: (callback: unknown) => never;
    declare createSession: (options?: unknown) => never;
    declare applyChangeset: (changeset: unknown, options?: unknown) => never;
  }

  for (const name of ["function", "aggregate", "setAuthorizer"]) member(DatabaseSync, name, thrower(`DatabaseSync.${name}`, NO_CALLBACKS));
  for (const name of ["createSession", "applyChangeset"]) member(DatabaseSync, name, thrower(`DatabaseSync.${name}`, NO_SESSIONS));

  function prepare(database: DatabaseSync, text: string, options: StatementOptions, flags: number): StatementSync {
    const handle = handleOf(database);
    const id = call(() => sql.prepareNode(handle, text, flags));
    return new StatementSync(INTERNAL, database, id, text, options);
  }

  function limitsOf(database: DatabaseSync): object {
    class DatabaseSyncLimits {}
    const limits = new DatabaseSyncLimits();
    for (const [name, id] of objectEntries(LimitIds)) {
      Object.defineProperty(limits, name, {
        enumerable: true,
        get: () => sql.limit(handleOf(database), id, READ_LIMIT),
        set: value => { sql.limit(handleOf(database), id, newLimit(value)); },
      });
    }
    return limits;
  }

  function newLimit(value: unknown): number {
    if (value === Infinity) return INT32_MAX;
    if (!isInt32(value)) throw typeError("Limit value must be a non-negative integer or Infinity.");
    if (value < 0) throw coded(new RangeError("Limit value must be non-negative."), "ERR_OUT_OF_RANGE");
    return value;
  }

  /** Statements of tagged templates, the latest used last. */
  class SQLTagStore {
    declare readonly capacity: number;
    declare readonly db: DatabaseSync;
    declare readonly size: number;
    #database: DatabaseSync;
    #capacity: number;
    #options: StatementOptions;
    #statements = new Map<string, StatementSync>();

    constructor(key: typeof INTERNAL, database: DatabaseSync, capacity: number, options: StatementOptions) {
      if (key !== INTERNAL) throw typeError("Illegal constructor", "ERR_ILLEGAL_CONSTRUCTOR");
      this.#database = database;
      this.#capacity = capacity;
      this.#options = options;
      ownGetters(this, { capacity: () => this.#capacity, db: () => this.#database, size: () => this.#statements.size });
    }

    #statement(parts: unknown, count: number): StatementSync {
      handleOf(this.#database);
      if (!Array.isArray(parts)) throw typeError("First argument must be an array of strings (template literal).");
      if (parts.some(part => typeof part !== "string")) throw typeError("Template literal parts must be strings.");
      const text = parts.map((part, index) => index < count ? `${part}?` : part).join("");
      const known = this.#statements.get(text);
      this.#statements.delete(text);
      const statement = known ?? prepare(this.#database, text, this.#options, PERSISTENT);
      if (isEmpty(statement)) throw stateError("The supplied SQL string contains no statements");
      this.#statements.set(text, statement);
      if (this.#capacity >= 0 && this.#statements.size > this.#capacity) this.#statements.delete(this.#statements.keys().next().value!);
      return statement;
    }

    run(parts: unknown, ...params: unknown[]) { return this.#statement(parts, params.length).run(...params); }
    get(parts: unknown, ...params: unknown[]) { return this.#statement(parts, params.length).get(...params); }
    all(parts: unknown, ...params: unknown[]) { return this.#statement(parts, params.length).all(...params); }
    iterate(parts: unknown, ...params: unknown[]) { return this.#statement(parts, params.length).iterate(...params); }
    clear() { this.#statements.clear(); }
  }

  class Session {
    constructor() {
      throw typeError("Illegal constructor", "ERR_ILLEGAL_CONSTRUCTOR");
    }
    declare changeset: () => never;
    declare patchset: () => never;
    declare close: () => never;
    [Symbol.dispose]() {}
  }
  for (const name of ["changeset", "patchset", "close"]) member(Session, name, thrower(`Session.${name}`, NO_SESSIONS));

  // --- backup ----------------------------------------------------------------

  function backupOptions(options: Record<string, unknown>) {
    const { rate = DEFAULT_RATE, progress } = options;
    if (!isInt32(rate)) throw argumentError("options.rate", "an integer");
    const source = nameOf(options.source, "options.source");
    const target = nameOf(options.target, "options.target");
    if (progress !== undefined && typeof progress !== "function") throw argumentError("options.progress", "a function");
    // No pages at a time would never end.
    return { rate: rate === 0 ? 1 : rate, source, target, progress: progress as ((state: object) => void) | undefined };
  }

  function backup(sourceDb: unknown, path: unknown, ...rest: unknown[]): Promise<number> {
    if (!(sourceDb instanceof DatabaseSync)) throw argumentError("sourceDb", "an object");
    handleOf(sourceDb);
    const target = databasePath(path);
    const options = backupOptions(rest.length > 0 ? optionsOf(rest[0]) : {});
    const source = handleOf(sourceDb);
    return copyPages(source, target, options);
  }

  async function copyPages(source: Handle, path: string, options: ReturnType<typeof backupOptions>): Promise<number> {
    const task = call(() => sql.backupStart(source, options.source, path, options.target));
    try {
      for (;;) {
        const [code, totalPages, remainingPages] = sql.backupStep(task, options.rate);
        const waits = code === Result.Busy || code === Result.Locked;
        if (code !== Result.Ok && code !== Result.Done && !waits) throw sqliteError(code);
        if (remainingPages === 0) return finished(code, totalPages);
        options.progress?.({ totalPages, remainingPages });
        if (waits) await new Promise(resolve => setTimeout(resolve, LOCKED_RETRY_MS));
      }
    } finally {
      sql.backupEnd(task);
    }
  }

  /** Nothing is left: either all is copied, or the first step never began. */
  function finished(code: number, totalPages: number): number {
    if (code === Result.Done) return totalPages;
    throw sqliteError(Result.Ok);
  }

  // --- shape -----------------------------------------------------------------

  function ownGetters(target: object, getters: Record<string, () => unknown>) {
    for (const [name, get] of objectEntries(getters)) Object.defineProperty(target, name, { get, enumerable: true });
  }

  function member(Class: Function, name: string, value: Function) {
    Object.defineProperty(Class.prototype, name, { value, writable: true, enumerable: true, configurable: true });
  }

  const isEmpty = (statement: StatementSync) => {
    try {
      return statement.columns() === undefined;
    } catch {
      return true;
    }
  };

  /** The members of a native class are enumerable. */
  function publish(Class: Function, tag?: string) {
    for (const name of Object.getOwnPropertyNames(Class.prototype).filter(key => key !== "constructor")) {
      member(Class, name, (Class.prototype as Record<string, Function>)[name]!);
    }
    if (tag) Object.defineProperty(Class.prototype, Symbol.toStringTag, { value: tag, configurable: true });
  }
  publish(DatabaseSync, "DatabaseSync");
  publish(StatementSync, "StatementSync");
  publish(SQLTagStore, "SQLTagStore");
  publish(Session);

  return { DatabaseSync: callable(DatabaseSync), StatementSync, Session, constants, backup };

  /** Bun's class says so with a code of its own when it is called without `new`. */
  function callable<Class extends Function>(target: Class): Class {
    const guarded = new Proxy(target, { apply() { throw typeError("Cannot call constructor without `new`", "ERR_CONSTRUCT_CALL_REQUIRED"); } });
    Object.defineProperty(target.prototype, "constructor", { value: guarded, writable: true, configurable: true });
    return guarded;
  }
})
