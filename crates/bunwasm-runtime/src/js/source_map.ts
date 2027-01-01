// module.SourceMap, after Bun's src/sourcemap_jsc/JSSourceMap.rs and its reader of mappings
// (docs/bun-patches/node-module-exports.md).
(function (internal: BunWasm.Internal) {
  "use strict";
  type Payload = { mappings?: unknown; sources?: unknown; names?: unknown };
  type Mapping = { line: number; column: number; source: number; originalLine: number; originalColumn: number; name: number };
  const DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const Vlq = { Bits: 5, Mask: 31, Continues: 32 } as const;
  /** The fields of a mapping in their order, with what Bun says of one that is missing or below zero. */
  const Field = { Column: 0, Source: 1, OriginalLine: 2, OriginalColumn: 3, Name: 4 } as const;
  const missing = ["Missing generated column value", "Invalid source index delta", "Missing original line", "Missing original column value", "Invalid name index delta"];
  const invalid = ["Invalid generated column value", "Invalid source index value", "Invalid original line value", "Invalid original column value", ""];
  const { error, validateObject } = internal.require("node_checks");

  function numbers(segment: string, at: number): number[] {
    const values: number[] = [];
    let value = 0;
    let shift = 0;
    for (const letter of segment) {
      const digit = DIGITS.indexOf(letter);
      if (digit < 0) break;
      value += (digit & Vlq.Mask) * 2 ** shift;
      shift += Vlq.Bits;
      if (digit & Vlq.Continues) continue;
      values.push(value % 2 ? -Math.floor(value / 2) : value / 2);
      value = 0;
      shift = 0;
    }
    const whole = values.length > Field.Source ? Field.OriginalColumn : Field.Column;
    if (values.length <= whole) throw new SyntaxError(`${missing[values.length]} at ${at}`);
    return values;
  }

  function parse(text: string, sources: number): Mapping[] {
    const mappings: Mapping[] = [];
    const last = [0, 0, 0, 0, 0];
    let named = false;
    let at = 0;
    let line = 0;
    function advance(field: number, by: number) {
      last[field] += by;
      const tooFar = field === Field.Source && last[field] >= sources;
      if (invalid[field] && (last[field] < 0 || tooFar)) throw new SyntaxError(`${invalid[field]} at ${at}`);
    }
    for (const row of text.split(";")) {
      last[Field.Column] = 0;
      for (const segment of row.split(",")) {
        const values = segment === "" ? [] : numbers(segment, at);
        for (const [field, value] of values.slice(0, last.length).entries()) advance(field, value);
        named ||= values.length > Field.Name;
        at += segment.length + 1;
        // A segment with only a column belongs to no source.
        if (values.length <= Field.OriginalColumn) continue;
        const [column, source, originalLine, originalColumn, name] = last;
        // Bun keeps the last name for the mappings after it that have none.
        mappings.push({ line, column, source, originalLine, originalColumn, name: named ? name : -1 });
      }
      line++;
    }
    mappings.sort((left, right) => left.line - right.line || left.column - right.column);
    return mappings;
  }

  const texts = (values: unknown) => (Array.isArray(values) ? values.map(String) : []);
  const whole = (value: unknown) => Math.trunc(Number(value)) || 0;

  class SourceMap {
    #payload: Payload;
    #lengths: readonly number[] | undefined;
    #sources: readonly string[];
    #names: readonly string[];
    #mappings: readonly Mapping[];
    constructor(payload: Payload, options?: { lineLengths?: unknown }) {
      validateObject(payload, "payload");
      const { mappings, sources, names } = payload;
      if (mappings === undefined || mappings === null) throw Object.assign(new TypeError("payload 'mappings' must be a string"), { code: "ERR_INVALID_ARG_TYPE" });
      if (Array.isArray(options?.lineLengths)) this.#lengths = options.lineLengths;
      this.#payload = payload;
      this.#sources = texts(sources);
      this.#names = texts(names);
      this.#mappings = parse(String(mappings), this.#sources.length);
    }
    /** The last mapping of the line that starts at the column or before it. */
    #find(line: unknown, column: unknown): Mapping | undefined {
      const [row, place] = [whole(line), whole(column)];
      return this.#mappings.filter(mapping => mapping.line === row && mapping.column <= place).at(-1);
    }
    findEntry(line?: unknown, column?: unknown) {
      const found = this.#find(line, column);
      if (!found) return {};
      return {
        generatedLine: found.line, generatedColumn: found.column, originalLine: found.originalLine, originalColumn: found.originalColumn,
        originalSource: this.#sources[found.source], name: this.#names[found.name],
      };
    }
    findOrigin(line?: unknown, column?: unknown) {
      const found = this.#find(line, column);
      if (!found) return {};
      return { name: this.#names[found.name], line: found.originalLine, column: found.originalColumn, fileName: this.#sources[found.source] };
    }
    get lineLengths() { return this.#lengths; }
    get payload() { return this.#payload; }
    get [Symbol.toStringTag]() { return "SourceMap"; }
  }
  Object.defineProperty(SourceMap, "length", { value: 0, configurable: true });
  for (const name of ["findEntry", "findOrigin", "lineLengths", "payload"]) {
    Object.defineProperty(SourceMap.prototype, name, { ...Object.getOwnPropertyDescriptor(SourceMap.prototype, name), enumerable: true });
  }

  return new Proxy(SourceMap, {
    apply() { throw error("ERR_ILLEGAL_CONSTRUCTOR", "TypeError", "SourceMap constructor cannot be invoked without 'new'"); },
  });
})
