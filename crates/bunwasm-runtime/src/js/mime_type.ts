// util.MIMEType and util.MIMEParams, after Bun's JSMIMEType.cpp and JSMIMEParams.cpp
// (src/jsc/bindings/webcore); see docs/bun-patches/node-util-exports.md.
(function (_internal: BunWasm.Internal) {
  "use strict";
  type Parsed = { name: string; value: string; next: number } | { name: undefined; next: number };

  const NOT_TOKEN = /[^!#$%&'*+\-.^_`|~A-Za-z0-9]/;
  // oxlint-disable-next-line no-control-regex -- the code points of an HTTP quoted string.
  const NOT_QUOTED = /[^\t\u0020-\u007E\u0080-\u00FF]/;
  const LEADING_SPACE = /^[\r\n\t ]*/;
  const TRAILING_SPACE = /[\r\n\t ]+$/;
  const QUOTED_VALUE = /"((?:[^"\\]|\\[^])*)("?)/y;
  const NOT_FOUND = -1;

  const asciiLower = (text: string) => text.replace(/[A-Z]+/g, letters => letters.toLowerCase());
  const endOf = (text: string, stop: string, from: number) => {
    const found = text.indexOf(stop, from);
    return found === NOT_FOUND ? text.length : found;
  };

  function encodeValue(value: string): string {
    if (value === "") return '""';
    return NOT_TOKEN.test(value) ? `"${value.replace(/["\\]/g, "\\$&")}"` : value;
  }

  function quotedValue(text: string, start: number): { value: string; end: number } {
    QUOTED_VALUE.lastIndex = start;
    const [whole, value, quote] = QUOTED_VALUE.exec(text)!;
    const end = start + whole.length;
    return { value: value.replace(/\\([^])/g, "$1"), end: quote === "" ? endOf(text, ";", end) : end };
  }

  /** The parameter at `start`; no name for one that has no value or is not valid. */
  function parameterAt(text: string, start: number): Parsed {
    let stop = start;
    while (stop < text.length && text[stop] !== ";" && text[stop] !== "=") stop++;
    if (text[stop] !== "=") return { name: undefined, next: stop + 1 };
    const name = asciiLower(text.slice(start, stop));
    const from = stop + 1;
    const token = { value: text.slice(from, endOf(text, ";", from)).replace(TRAILING_SPACE, ""), end: endOf(text, ";", from) };
    const isQuoted = text[from] === '"';
    const { value, end } = isQuoted ? quotedValue(text, from) : token;
    const next = text[end] === ";" ? end + 1 : end;
    const isValid = name !== "" && !NOT_TOKEN.test(name) && !NOT_QUOTED.test(value) && (isQuoted || value !== "");
    return isValid ? { name, value, next } : { name: undefined, next };
  }

  function parseParameters(text: string, params: Map<string, string>) {
    let position = 0;
    while (true) {
      position += LEADING_SPACE.exec(text.slice(position))![0].length;
      if (position >= text.length) return;
      const parsed = parameterAt(text, position);
      if (parsed.name !== undefined && !params.has(parsed.name)) params.set(parsed.name, parsed.value);
      position = parsed.next;
    }
  }

  return function create(makeError: BunWasm.MakeBuiltinError) {
    let parametersOf!: (text: string) => MIMEParams;
    const invalid = (part: string, text: string, position: number) => makeError("ERR_INVALID_MIME_SYNTAX", "TypeError", part, text, position);

    function checkToken(part: string, text: string, whole = text): string {
      const position = text.search(NOT_TOKEN);
      if (text === "" || position !== NOT_FOUND) throw invalid(part, whole, position);
      return text;
    }

    class MIMEParams {
      readonly #values = new Map<string, string>();
      static {
        parametersOf = (text) => {
          const params = new MIMEParams();
          parseParameters(text, params.#values);
          return params;
        };
      }
      get(name: string) { return this.#values.get(`${name}`) ?? null; }
      has(name: string) { return this.#values.has(`${name}`); }
      set(name: string, value: string) {
        name = `${name}`;
        value = `${value}`;
        checkToken("parameter name", name);
        const position = value.search(NOT_QUOTED);
        if (position !== NOT_FOUND) throw invalid("parameter value", value, position);
        this.#values.set(name, value);
      }
      delete(name: string) { this.#values.delete(`${name}`); }
      toString() { return Array.from(this.#values, ([name, value]) => `${name}=${encodeValue(value)}`).join(";"); }
      entries() { return this.#values.entries(); }
      keys() { return this.#values.keys(); }
      values() { return this.#values.values(); }
    }

    class MIMEType {
      #type: string;
      #subtype: string;
      readonly #params: MIMEParams;
      constructor(input: unknown) {
        const text = `${input as string}`;
        const start = LEADING_SPACE.exec(text)![0].length;
        const slash = text.indexOf("/", start);
        if (slash === NOT_FOUND) throw invalid("type", text, text.slice(start).search(NOT_TOKEN));
        this.#type = asciiLower(checkToken("type", text.slice(start, slash), text));
        const end = endOf(text, ";", slash + 1);
        this.#subtype = asciiLower(checkToken("subtype", text.slice(slash + 1, end).replace(TRAILING_SPACE, ""), text));
        this.#params = parametersOf(text.slice(end + 1));
      }
      get type() { return this.#type; }
      set type(value) { this.#type = asciiLower(checkToken("type", `${value}`)); }
      get subtype() { return this.#subtype; }
      set subtype(value) { this.#subtype = asciiLower(checkToken("subtype", `${value}`)); }
      get essence() { return `${this.#type}/${this.#subtype}`; }
      get params() { return this.#params; }
      toString() {
        const params = String(this.#params);
        return params === "" ? this.essence : `${this.essence};${params}`;
      }
    }

    for (const Class of [MIMEParams, MIMEType]) {
      const { prototype } = Class;
      Object.defineProperty(prototype, "toJSON", { value: prototype.toString, enumerable: true, writable: true, configurable: true });
      Object.defineProperty(prototype, Symbol.toStringTag, { value: Class.name, configurable: true });
    }
    Object.defineProperty(MIMEParams.prototype, Symbol.iterator, { value: MIMEParams.prototype.entries, writable: true, configurable: true });
    return { MIMEParams, MIMEType };
  };
})
