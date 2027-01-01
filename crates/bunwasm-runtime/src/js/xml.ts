// Bun.XML, after Bun's src/runtime/api/XMLObject.rs. The parser is Bun's own Rust crate.
(function (internal: BunWasm.Internal) {
  "use strict";
  const { Boolean } = internal.primordials;
  type Entry = [string, unknown];
  const formats = internal.require("formats");
  const { invalidArgument } = internal.require("bun_extras");
  const Key = { Attribute: "@", Reserved: "#", Text: "#text" } as const;
  const MOST_SPACES = 10;
  const NAME_START = ":A-Z_a-z\\xc0-\\xd6\\xd8-\\xf6\\xf8-\\u02ff\\u0370-\\u037d\\u037f-\\u1fff\\u200c\\u200d\\u2070-\\u218f\\u2c00-\\u2fef\\u3001-\\ud7ff\\uf900-\\ufdcf\\ufdf0-\\ufffd\\u{10000}-\\u{effff}";
  const NAME = new RegExp(`^[${NAME_START}][${NAME_START}\\-.0-9\\xb7\\u0300-\\u036f\\u203f\\u2040]*$`, "u");
  // oxlint-disable-next-line no-control-regex -- XML's Char production leaves most control characters out.
  const FORBIDDEN = /[^\t\n\r\x20-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u;
  const ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "\t": "&#x9;", "\n": "&#xA;", "\r": "&#xD;" };

  const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
  const isSkipped = (value: unknown) => value === undefined || typeof value === "symbol" || typeof value === "function";
  const isElement = (value: unknown): value is Record<string, unknown> => isObject(value) && !Array.isArray(value) && !(value instanceof Date);
  const fail = (message: string) => new Error(`XML.stringify${message}`);

  function unbox(value: unknown): unknown {
    const isBoxed = value instanceof Number || value instanceof String || value instanceof Boolean || value instanceof BigInt;
    return isBoxed ? value.valueOf() : value;
  }

  function checkCharacters(text: string) {
    const character = FORBIDDEN.exec(text)?.[0];
    if (character === undefined) return;
    throw fail(`: XML cannot represent the character U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`);
  }

  function checkName(name: string, what: string) {
    if (!NAME.test(name)) throw fail(`: '${name}' is not a valid XML ${what} name`);
  }

  function escape(text: string, isAttribute: boolean): string {
    checkCharacters(text);
    return text.replace(isAttribute ? /[&<>"\t\n\r]/g : /[&<>\r]/g, character => ESCAPES[character]);
  }

  /** The text of a value; undefined for one that is left out, and "" for null. */
  function scalar(given: unknown, what: string): string | undefined {
    const value = unbox(given);
    if (isSkipped(value)) return undefined;
    if (value === null) return "";
    if (!isObject(value)) return String(value);
    if (!(value instanceof Date)) throw fail(`: ${what} must be a string, number, boolean, bigint, Date, or null`);
    if (Number.isNaN(value.getTime())) throw fail(" cannot serialize an invalid Date");
    return value.toISOString();
  }

  function attribute(name: string, value: unknown): string {
    const text = scalar(value, "an attribute value");
    if (text === undefined || unbox(value) === null) return "";
    checkName(name, "attribute");
    return ` ${name}="${escape(text, true)}"`;
  }

  /** `{ name, attributes, children }`, rather than a document in the compact shape. */
  function isNode(value: Record<string, unknown>): boolean {
    if (typeof value.name !== "string") return false;
    return ["children", "attributes"].some(key => value[key] !== undefined || Object.hasOwn(value, key));
  }

  function comment(node: Record<string, unknown>): string {
    if (node.target !== undefined) throw fail(": a child with both 'comment' and 'target' is neither a comment nor a processing instruction");
    const text = node.comment;
    if (typeof text !== "string") throw fail(": a comment node's 'comment' must be a string");
    checkCharacters(text);
    if (text.includes("--") || text.endsWith("-")) throw fail(": a comment cannot contain '--' or end with '-'");
    return `<!--${text}-->`;
  }

  function instruction({ target, data }: Record<string, unknown>): string {
    if (typeof target !== "string") throw fail(": a processing instruction's 'target' must be a string");
    checkName(target, "processing instruction target");
    if (target.toLowerCase() === "xml") throw fail(": 'xml' is reserved and cannot be a processing instruction target");
    if (data === undefined || data === null || data === "") return `<?${target}?>`;
    if (typeof data !== "string") throw fail(": a processing instruction's 'data' must be a string");
    checkCharacters(data);
    if (data.includes("?>")) throw fail(": processing instruction data cannot contain '?>'");
    return `<?${target} ${data}?>`;
  }

  class Writer {
    readonly #unit: string;
    readonly #open = new Set<object>();
    #depth = 0;

    constructor(unit: string) { this.#unit = unit; }

    #visit(value: object, write: () => string): string {
      if (this.#open.has(value)) throw new Error("Converting circular structure to XML");
      this.#open.add(value);
      const text = write();
      this.#open.delete(value);
      return text;
    }

    get #newline(): string { return this.#unit === "" ? "" : `\n${this.#unit.repeat(this.#depth)}`; }

    /** Children on lines of their own, unless there is text among them, which is kept as it is. */
    #content(hasText: boolean, write: (separator: string) => string): string {
      if (this.#unit === "" || hasText) return write("");
      this.#depth++;
      const text = write(this.#newline);
      this.#depth--;
      return text + this.#newline;
    }

    node(node: Record<string, unknown>): string {
      return this.#visit(node, () => {
        const { name } = node;
        if (typeof name !== "string") throw fail(": element children must be strings, { name, attributes, children } elements, { comment } or { target, data }");
        checkName(name, "element");
        const start = `<${name}${this.#attributes(node.attributes)}`;
        const children = this.#children(node.children);
        if (children.length === 0) return `${start}/>`;
        const content = this.#content(children.some(child => !isElement(child)), separator => children.map(child => separator + this.#child(child)).join(""));
        return `${start}>${content}</${name}>`;
      });
    }

    #attributes(attributes: unknown): string {
      if (attributes === undefined || attributes === null) return "";
      if (!isObject(attributes) || Array.isArray(attributes)) throw fail(": a node's attributes must be an object");
      return Object.entries(attributes).map(([name, value]) => attribute(name, value)).join("");
    }

    #children(children: unknown): unknown[] {
      if (children === undefined || children === null) return [];
      if (!Array.isArray(children)) throw fail(": a node's children must be an array");
      return children.map(unbox).filter(child => child !== null && !isSkipped(child));
    }

    #child(child: unknown): string {
      if (Array.isArray(child)) throw fail(": a node's children cannot contain arrays");
      if (!isElement(child)) return escape(scalar(child, "a text child") ?? "", false);
      if (child.name === undefined && child.comment !== undefined) return comment(child);
      if (child.name === undefined && child.target !== undefined) return instruction(child);
      return this.node(child);
    }

    document(document: Record<string, unknown>): string {
      return this.#visit(document, () => {
        const roots = Object.entries(document).map(([key, value]): Entry => [key, unbox(value)]).filter(([, value]) => !isSkipped(value));
        roots.forEach(([key, value], index) => this.#checkRoot(key, value, index));
        if (roots.length === 0) throw fail(": the top-level object must have one key naming the root element");
        return this.#element(roots[0][0], roots[0][1], "");
      });
    }

    #checkRoot(key: string, value: unknown, index: number) {
      const isName = !key.startsWith(Key.Attribute) && !key.startsWith(Key.Reserved);
      if (!isName) throw fail(`: the top-level object is the document, so it can only contain the root element (found '${key}')`);
      if (index > 0) throw fail(": an XML document has exactly one root element, but the top-level object has more than one key");
      if (Array.isArray(value)) throw fail(`: the root element '${key}' cannot be an array (an XML document has exactly one root element)`);
    }

    #element(name: string, given: unknown, separator: string): string {
      const value = unbox(given);
      if (Array.isArray(value)) return this.#visit(value, () => this.#list(name, value, separator));
      if (isElement(value)) return this.#visit(value, () => this.#object(name, value));
      checkName(name, "element");
      const text = scalar(value, "element content");
      return text ? `<${name}>${escape(text, false)}</${name}>` : `<${name}/>`;
    }

    #list(name: string, items: readonly unknown[], separator: string): string {
      const written = Array.from(items, unbox).filter(item => !isSkipped(item));
      return written.map(item => {
        if (Array.isArray(item)) throw fail(`: nested arrays cannot be represented (element '${name}')`);
        return this.#element(name, item, separator);
      }).join(separator);
    }

    #object(name: string, object: Record<string, unknown>): string {
      checkName(name, "element");
      const entries = Object.entries(object).filter(([, value]) => !isSkipped(value));
      const attributes = entries.filter(([key]) => key.startsWith(Key.Attribute));
      const content = entries.filter(([key, value]) => !key.startsWith(Key.Attribute) && this.#hasOutput(key, value));
      const start = `<${name}${attributes.map(([key, value]) => attribute(key.slice(1), value)).join("")}`;
      if (content.length === 0) return `${start}/>`;
      const hasText = content.some(([key]) => key === Key.Text);
      const written = this.#content(hasText, separator => content.map(([key, value]) => this.#property(key, value, separator)).join(""));
      return `${start}>${written}</${name}>`;
    }

    #hasOutput(key: string, given: unknown): boolean {
      if (key === Key.Text) return Boolean(scalar(given, Key.Text));
      if (key.startsWith(Key.Reserved)) throw fail(`: unknown key '${key}' (keys starting with '#' are reserved; text content is "#text")`);
      const value = unbox(given);
      return !Array.isArray(value) || value.some(item => !isSkipped(unbox(item)));
    }

    #property(key: string, value: unknown, separator: string): string {
      if (key === Key.Text) return escape(scalar(value, Key.Text) ?? "", false);
      return separator + this.#element(key, value, separator);
    }
  }

  function unitOf(given: unknown): string {
    const space = unbox(given);
    if (typeof space === "string") return space.slice(0, MOST_SPACES);
    return typeof space === "number" && space >= 1 ? " ".repeat(Math.min(space, MOST_SPACES)) : "";
  }

  function stringify(value: unknown, replacer: unknown, space: unknown): string | undefined {
    if (isSkipped(value)) return undefined;
    if (replacer !== undefined && replacer !== null) throw fail(" does not support the replacer argument");
    const root = unbox(value);
    if (!isObject(root) || Array.isArray(root)) {
      throw fail(" expects an object: a { name, attributes, children } node or an object with a single root element key");
    }
    const writer = new Writer(unitOf(space));
    return isNode(root) ? writer.node(root) : writer.document(root);
  }

  function isCompact(options: unknown): boolean {
    if (options === undefined || options === null) return true;
    if (!isObject(options)) throw invalidArgument("XML.parse options must be an object");
    const { compact } = options;
    if (compact !== undefined && typeof compact !== "boolean") throw invalidArgument("compact must be a boolean");
    return compact ?? true;
  }

  function parse(input: unknown, options: unknown): unknown {
    const isText = typeof input === "string";
    const isBytes = ArrayBuffer.isView(input) || input instanceof ArrayBuffer || input instanceof SharedArrayBuffer || input instanceof internal.web.Blob;
    if (!isText && !isBytes) throw invalidArgument("input must be a string, ArrayBuffer, ArrayBufferView or Blob");
    if (isCompact(options)) return formats.parse(input, isText ? "XML" : "XML-bytes");
    return formats.parse(input, isText ? "XML-nodes" : "XML-nodes-bytes");
  }

  return {
    parse(input: unknown, options: unknown) { return parse(input, options); },
    stringify(value: unknown, replacer: unknown, space: unknown) { return stringify(value, replacer, space); },
  };
})
