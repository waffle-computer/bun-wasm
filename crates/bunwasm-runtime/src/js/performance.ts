// `performance` and its classes, as Bun's own (src/jsc/bindings/webcore/Performance*.cpp): marks,
// measures and their observers. Nothing here records a resource timing, and neither does Bun.
(function (internal: BunWasm.Internal) {
  "use strict";
  type Detail = { detail?: unknown };
  type MarkOptions = Detail & { startTime?: number };
  type MeasureOptions = Detail & { start?: string | number; end?: string | number; duration?: number };
  type ObserveOptions = { entryTypes?: unknown; type?: unknown; buffered?: unknown };
  type ObserverCallback = (this: PerformanceObserver, list: PerformanceObserverEntryList, observer: PerformanceObserver) => void;
  const { native } = internal;
  const { DOMException, EventTarget } = internal.web;
  const EntryType = { Mark: "mark", Measure: "measure", Resource: "resource" } as const;
  const ErrorCode = { IllegalConstructor: "ERR_ILLEGAL_CONSTRUCTOR", InvalidThis: "ERR_INVALID_THIS", MissingArgs: "ERR_MISSING_ARGS", InvalidArgType: "ERR_INVALID_ARG_TYPE" } as const;
  const INSPECT = Symbol.for("nodejs.util.inspect.custom");
  const NANOSECONDS_PER_MILLISECOND = 1e6;
  /** Lets this file construct what a program may not. */
  const own = Symbol("performance");
  const timeOrigin = native.timeOrigin();
  const now = () => (internal.fakeTimers?.active ? internal.fakeTimers.elapsedNanoseconds / NANOSECONDS_PER_MILLISECOND : native.now());

  const coded = (message: string, code: string) => Object.assign(new TypeError(message), { code });
  const typeError = () => new TypeError("Type error");

  function mayConstruct(token: unknown) {
    if (token !== own) throw coded("Illegal constructor", ErrorCode.IllegalConstructor);
  }

  function needArguments(count: number, least: number) {
    if (count < least) throw coded("Not enough arguments", ErrorCode.MissingArgs);
  }

  const isObject = (value: unknown): value is object => value !== null && (typeof value === "object" || typeof value === "function");

  /** The members of a web interface, which are enumerable, but for those that Bun hides. */
  function expose(constructor: { name: string; prototype: object }, hidden: readonly string[] = []) {
    const { prototype } = constructor;
    for (const [name, descriptor] of internal.primordials.objectEntries(Object.getOwnPropertyDescriptors(prototype))) {
      if (name === "constructor" || hidden.includes(name)) continue;
      Object.defineProperty(prototype, name, { ...descriptor, enumerable: true });
    }
    Object.defineProperty(prototype, Symbol.toStringTag, { value: constructor.name, configurable: true });
  }

  /** Accessors that only an instance could answer, and this runtime makes none. */
  function defineEmptyAccessors(constructor: { name: string; prototype: object }, names: readonly string[]) {
    for (const name of names) {
      Object.defineProperty(constructor.prototype, name, {
        get() { throw new TypeError(`The ${constructor.name}.${name} getter can only be used on instances of ${constructor.name}`); },
        enumerable: true,
        configurable: true,
      });
    }
  }

  let readEntry: (entry: PerformanceEntry) => { name: string; entryType: string; startTime: number; duration: number };
  class PerformanceEntry {
    #fields;
    static {
      readEntry = entry => entry.#fields;
    }
    constructor(...[token, name, entryType, startTime, duration]: [token?: symbol, name?: string, entryType?: string, startTime?: number, duration?: number]) {
      mayConstruct(token);
      this.#fields = { name: name!, entryType: entryType!, startTime: startTime!, duration: duration! };
    }
    static #read<Field extends "name" | "entryType" | "startTime" | "duration">(entry: PerformanceEntry, field: Field) {
      if (!(#fields in entry)) throw new TypeError(`The PerformanceEntry.${field} getter can only be used on instances of PerformanceEntry`);
      return entry.#fields[field];
    }
    get name() { return PerformanceEntry.#read(this, "name"); }
    get entryType() { return PerformanceEntry.#read(this, "entryType"); }
    get startTime() { return PerformanceEntry.#read(this, "startTime"); }
    get duration() { return PerformanceEntry.#read(this, "duration"); }
    toJSON(): object {
      return { ...this.#fields };
    }
    [INSPECT](_depth: number, options: BunWasm.InspectOptions) {
      return `${this.constructor.name} ${internal.require("inspect").nodeInspect(this.toJSON(), options)}`;
    }
  }

  /** The two kinds of entry that carry a detail, which is a clone. */
  function detailOf(options: Detail | undefined) {
    const detail = options?.detail;
    return detail === undefined || detail === null ? null : internal.require("structured_clone").structuredClone(detail);
  }

  class PerformanceMark extends PerformanceEntry {
    #detail;
    constructor(name: string, options?: MarkOptions) {
      needArguments(arguments.length, 1);
      if (options !== undefined && options !== null && !isObject(options)) throw typeError();
      const startTime = options?.startTime === undefined ? now() : Number(options.startTime);
      if (!(startTime >= 0)) throw typeError();
      super(own, String(name), EntryType.Mark, startTime, 0);
      this.#detail = detailOf(options);
    }
    get detail(): unknown {
      if (!(#detail in this)) throw new TypeError("The PerformanceMark.detail getter can only be used on instances of PerformanceMark");
      return this.#detail;
    }
    toJSON() {
      return { ...super.toJSON(), detail: this.#detail };
    }
  }

  class PerformanceMeasure extends PerformanceEntry {
    #detail;
    constructor(...[token, name, startTime, endTime, options]: [token?: symbol, name?: string, startTime?: number, endTime?: number, options?: Detail]) {
      mayConstruct(token);
      super(own, name, EntryType.Measure, startTime, endTime! - startTime!);
      this.#detail = detailOf(options);
    }
    get detail(): unknown {
      if (!(#detail in this)) throw new TypeError("The PerformanceMeasure.detail getter can only be used on instances of PerformanceMeasure");
      return this.#detail;
    }
    toJSON() {
      return { ...super.toJSON(), detail: this.#detail };
    }
  }

  class PerformanceResourceTiming extends PerformanceEntry {
    constructor() { super(); }
    toJSON() { return super.toJSON(); }
  }

  class PerformanceServerTiming {
    constructor() { mayConstruct(undefined); }
    toJSON() { return {}; }
  }

  // The names of a page's navigation, which no process has: Bun answers 0 for each.
  const navigationNames = [
    "navigationStart", "unloadEventStart", "unloadEventEnd", "redirectStart", "redirectEnd", "fetchStart", "domainLookupStart",
    "domainLookupEnd", "connectStart", "connectEnd", "secureConnectionStart", "requestStart", "responseStart", "responseEnd",
    "domLoading", "domInteractive", "domContentLoadedEventStart", "domContentLoadedEventEnd", "domComplete", "loadEventStart", "loadEventEnd",
  ];
  class PerformanceTiming {
    constructor(...[token]: [token?: symbol]) { mayConstruct(token); }
  }
  for (const name of navigationNames) Object.defineProperty(PerformanceTiming.prototype, name, { get: () => 0, configurable: true });
  Object.defineProperty(PerformanceTiming.prototype, "toJSON", {
    value: function toJSON() { return Object.fromEntries(navigationNames.map(name => [name, 0])); },
    writable: true,
    configurable: true,
  });

  const byStart = (a: PerformanceEntry, b: PerformanceEntry) => readEntry(a).startTime - readEntry(b).startTime;
  const named = (name: unknown) => (entry: PerformanceEntry) => readEntry(entry).name === String(name);
  const typed = (type: unknown) => (entry: PerformanceEntry) => readEntry(entry).entryType === String(type);

  /** `getEntriesByName` and `getEntriesByType` of the timeline and of an observer's list. */
  function pickByName(entries: PerformanceEntry[], count: number, name: unknown, type: unknown) {
    needArguments(count, 1);
    const found = entries.filter(named(name));
    return type === undefined ? found : found.filter(typed(type));
  }

  class PerformanceObserverEntryList {
    #entries;
    constructor(...[token, entries]: [token?: symbol, entries?: PerformanceEntry[]]) {
      mayConstruct(token);
      this.#entries = entries!;
      this.#entries.sort(byStart);
    }
    getEntries() { return this.#entries.slice(); }
    getEntriesByType(type: unknown) {
      needArguments(arguments.length, 1);
      return this.#entries.filter(typed(type));
    }
    getEntriesByName(name: unknown, type?: unknown) { return pickByName(this.#entries, arguments.length, name, type); }
  }

  const marks: PerformanceEntry[] = [];
  const measures: PerformanceEntry[] = [];
  function timeline() {
    const entries = marks.concat(measures);
    entries.sort(byStart);
    return entries;
  }
  const observers = new Set<PerformanceObserver>();
  const supportedEntryTypes = Object.freeze([EntryType.Mark, EntryType.Measure, EntryType.Resource]);
  const supported = (type: unknown) => (supportedEntryTypes as readonly unknown[]).includes(type);

  let deliver: (observer: PerformanceObserver, entry: PerformanceEntry) => void;
  class PerformanceObserver {
    static get supportedEntryTypes() { return supportedEntryTypes; }
    #callback;
    #types = new Set<unknown>();
    #mode: "type" | "entryTypes" | undefined;
    #entries: PerformanceEntry[] = [];
    #scheduled = false;
    static {
      deliver = (observer, entry) => observer.#receive(entry);
    }
    constructor(callback: ObserverCallback) {
      needArguments(arguments.length, 1);
      if (typeof callback !== "function") throw coded("Argument 1 ('callback') to the PerformanceObserver constructor must be a function", ErrorCode.InvalidArgType);
      this.#callback = callback;
    }
    #receive(entry: PerformanceEntry) {
      if (!this.#types.has(readEntry(entry).entryType)) return;
      this.#entries.push(entry);
      this.#schedule();
    }
    #schedule() {
      if (this.#scheduled) return;
      this.#scheduled = true;
      internal.realTimers.setImmediate(() => {
        this.#scheduled = false;
        const entries = this.takeRecords();
        if (entries.length > 0) this.#callback.call(this, new PerformanceObserverEntryList(own, entries), this);
      });
    }
    observe(options?: ObserveOptions) {
      if (options !== undefined && options !== null && !isObject(options)) throw typeError();
      const { entryTypes, type, buffered } = options ?? {};
      if (entryTypes === undefined && type === undefined) throw new TypeError("no type or entryTypes were provided");
      if (entryTypes !== undefined && type !== undefined) throw new TypeError("either entryTypes or type must be provided");
      const mode = entryTypes === undefined ? "type" : "entryTypes";
      if (this.#mode !== undefined && this.#mode !== mode) throw new DOMException("observer type can't be changed once registered", "InvalidModificationError");
      const types = mode === "type" ? [type] : Array.from(entryTypes as Iterable<unknown>);
      const known = types.filter(supported);
      if (known.length === 0) return;
      this.#mode = mode;
      if (mode === "entryTypes") this.#types.clear();
      for (const one of known) this.#types.add(one);
      observers.add(this);
      if (mode === "type" && buffered) for (const entry of timeline().filter(typed(type))) this.#receive(entry);
    }
    disconnect() {
      observers.delete(this);
      this.#types.clear();
      this.#entries = [];
      this.#mode = undefined;
    }
    takeRecords() {
      return this.#entries.splice(0);
    }
  }

  function record(entries: PerformanceEntry[], entry: PerformanceEntry) {
    entries.push(entry);
    for (const observer of observers) deliver(observer, entry);
  }

  /** A mark's name or a time, to a time. */
  function timeOf(mark: string | number) {
    if (typeof mark === "number") {
      if (!(mark >= 0)) throw typeError();
      return mark;
    }
    const found = marks.filter(named(mark)).at(-1);
    if (!found) throw new DOMException(`No mark named '${mark}' exists`, "SyntaxError");
    return readEntry(found).startTime;
  }

  function measureEnd({ start, end, duration }: MeasureOptions) {
    if (end !== undefined) return timeOf(end);
    if (start !== undefined && duration !== undefined) return timeOf(start) + timeOf(Number(duration));
    return now();
  }

  function measureStart({ start, end, duration }: MeasureOptions) {
    if (start !== undefined) return timeOf(start);
    if (end !== undefined && duration !== undefined) return timeOf(end) - timeOf(Number(duration));
    return 0;
  }

  function measureOptions(start: unknown, end: unknown): MeasureOptions {
    if (!isObject(start)) return { start: start == null ? undefined : String(start), end: end === undefined ? undefined : String(end) };
    const options = start as MeasureOptions;
    const given = [options.start, options.end, options.duration].filter(value => value !== undefined).length;
    const all = 3;
    if (given === all || (end !== undefined && (given > 0 || options.detail !== undefined))) throw typeError();
    return end === undefined ? options : { end: String(end) };
  }

  function clear(entries: PerformanceEntry[], name: unknown) {
    const kept = name === undefined ? [] : entries.filter(entry => !named(name)(entry));
    entries.splice(0, entries.length, ...kept);
  }

  function missing(name: string) {
    return coded(`The "${name}" argument must be specified`, ErrorCode.MissingArgs);
  }

  let isPerformance: (value: object) => boolean;
  class Performance extends EventTarget {
    #timing: PerformanceTiming | undefined;
    declare onresourcetimingbufferfull: ((event: Event) => void) | null;
    static {
      isPerformance = value => #timing in value;
      // An accessor in Bun, which keeps the handler; no buffer fills here, so none is called.
      let handler: unknown = null;
      Object.defineProperty(this.prototype, "onresourcetimingbufferfull", {
        get: () => handler,
        set(value: unknown) { handler = typeof value === "function" ? value : null; },
        enumerable: true,
        configurable: true,
      });
    }
    constructor(...[token]: [token?: symbol]) {
      mayConstruct(token);
      super();
      Object.defineProperty(this, "now", { value: now, writable: true, enumerable: true, configurable: true });
    }
    static #check(value: object, method: string) {
      if (!isPerformance(value)) throw coded(`Can only call Performance.${method} on instances of Performance`, ErrorCode.InvalidThis);
    }
    get timeOrigin() {
      if (!isPerformance(this)) throw new TypeError("The Performance.timeOrigin getter can only be used on instances of Performance");
      return internal.fakeTimers?.timeOrigin ?? timeOrigin;
    }
    get timing() {
      if (!isPerformance(this)) throw new TypeError("The Performance.timing getter can only be used on instances of Performance");
      return this.#timing ??= new PerformanceTiming(own);
    }
    toJSON() {
      Performance.#check(this, "toJSON");
      return { timeOrigin: this.timeOrigin, timing: this.timing };
    }
    getEntries() {
      Performance.#check(this, "getEntries");
      return timeline();
    }
    getEntriesByType(type: unknown) {
      Performance.#check(this, "getEntriesByType");
      if (arguments.length === 0) throw missing("type");
      return timeline().filter(typed(type));
    }
    getEntriesByName(name: unknown, type?: unknown) {
      Performance.#check(this, "getEntriesByName");
      if (arguments.length === 0) throw missing("name");
      return pickByName(timeline(), arguments.length, name, type);
    }
    clearResourceTimings() {
      Performance.#check(this, "clearResourceTimings");
    }
    setResourceTimingBufferSize(maxSize: number) {
      Performance.#check(this, "setResourceTimingBufferSize");
      needArguments(arguments.length, 1);
      void (maxSize >>> 0);
    }
    mark(name: string, options?: MarkOptions) {
      Performance.#check(this, "mark");
      needArguments(arguments.length, 1);
      const entry = new PerformanceMark(name, options);
      record(marks, entry);
      return entry;
    }
    clearMarks(name?: unknown) {
      Performance.#check(this, "clearMarks");
      clear(marks, name);
    }
    measure(name: string, start?: unknown, end?: unknown) {
      Performance.#check(this, "measure");
      needArguments(arguments.length, 1);
      const options = measureOptions(start, end);
      const endTime = measureEnd(options);
      const entry = new PerformanceMeasure(own, String(name), measureStart(options), endTime, options);
      record(measures, entry);
      return entry;
    }
    clearMeasures(name?: unknown) {
      Performance.#check(this, "clearMeasures");
      clear(measures, name);
    }
    // Bun's keeps nothing either, and may be called without a receiver.
    markResourceTiming() {}
  }
  // A class field would shadow the accessor of the prototype.
  const performance = new Performance(own);

  expose(PerformanceEntry);
  expose(PerformanceMark, ["toJSON"]);
  expose(PerformanceMeasure, ["toJSON"]);
  defineEmptyAccessors(PerformanceResourceTiming, [
    "initiatorType", "nextHopProtocol", "workerStart", "redirectStart", "redirectEnd", "fetchStart", "domainLookupStart", "domainLookupEnd",
    "connectStart", "connectEnd", "secureConnectionStart", "requestStart", "responseStart", "responseEnd", "transferSize", "encodedBodySize",
    "decodedBodySize", "serverTiming",
  ]);
  expose(PerformanceResourceTiming);
  defineEmptyAccessors(PerformanceServerTiming, ["name", "duration", "description"]);
  for (const constructor of [PerformanceServerTiming, PerformanceTiming, PerformanceObserverEntryList, PerformanceObserver, Performance]) expose(constructor);

  return {
    Performance, PerformanceEntry, PerformanceMark, PerformanceMeasure, PerformanceObserver, PerformanceObserverEntryList,
    PerformanceResourceTiming, PerformanceServerTiming, PerformanceTiming, performance,
  };
})
