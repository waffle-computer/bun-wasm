// Bun.sliceAnsi, after Bun's src/jsc/bindings/sliceAnsi.cpp: the columns `start` to `end` of text with
// escape sequences, with the styles and the link of that part opened before it and closed behind it.
(function (internal: BunWasm.Internal) {
  "use strict";
  const { Boolean } = internal.primordials;
  const { PLAIN, ClusterBreaks, Cluster, classify, closingCode, codePointWidth, visibleWidth } = internal.require("text_width");
  const Kind = { Style: "style", Link: "link", Control: "control" } as const;
  const Code = { LineFeed: 0x0a, CarriageReturn: 0x0d } as const;
  const Color = { Foreground: 38, Background: 48, Underline: 58, Indexed: 5, Rgb: 2 } as const;
  const ENDING_CODES: ReadonlySet<number> = new Set([0, 22, 23, 24, 25, 27, 28, 29, 39, 49, 54, 55, 59, 75]);
  /** The ends that close several styles, of which each keeps its own place. */
  const SHARED_ENDS: ReadonlySet<number> = new Set([22, 23, 24, 54]);
  const MOST_PARAMETERS = 32;
  const MOST_DIGITS = 6;
  const RESET = "\x1b[0m";

  type Kind = (typeof Kind)[keyof typeof Kind];
  interface Token { kind: Kind; text: string; link?: Link }
  interface Link { opening: string; closing: string; isOpen: boolean }
  interface Range { start: number; end: number; hasCutEnd: boolean | undefined }

  // Unlike a terminal, a slice keeps the text behind a link, string or introducer that nothing ends.
  /* oxlint-disable no-control-regex -- Escape sequences are made of control characters. */
  const INTRODUCER = /[\x1b\x90\x98\x9b-\x9f]/;
  const LINK = /(\x1b\]|\x9d)8;[^;\x07\x18\x1a\x9c\x1b]*;([^\x07\x18\x1a\x9c\x1b]*)(\x1b\\|[\x07\x9c])/y;
  const CONTROL = [
    /\x1b\\|\x9c/,
    /(?:\x1b\]|\x9d)[^\x07\x18\x1a\x9c\x1b]*(?:\x1b\\|[\x07\x18\x1a\x9c]|(?=\x1b))/,
    /(?:\x1b[PX^_]|[\x90\x98\x9e\x9f])[^\x18\x1a\x9c\x1b]*(?:\x1b\\|[\x18\x1a\x9c]|(?=\x1b))/,
    /(?:\x1b\[|\x9b)[^\x40-\x7e\x18\x1a\x9c\x1b]*(?:[\x40-\x7e\x18\x1a\x9c]|(?=\x1b)|$)/,
    /\x1b(?:$|(?=\x1b)|[\x20-\x2f](?:(?=\x1b)|[^]|$)|[0-OQ-WYZ`-~])/,
  ];
  const STYLE = /^(\x1b\[|\x9b)([\d;:]*)m$/;
  /* oxlint-enable no-control-regex */
  const controlHere = new RegExp(CONTROL.map(part => part.source).join("|"), "y");

  function readToken(text: string, at: number): Token | undefined {
    if (!INTRODUCER.test(text[at])) return undefined;
    LINK.lastIndex = at;
    const link = LINK.exec(text);
    if (link) return { kind: Kind.Link, text: link[0], link: { opening: link[0], closing: `${link[1]}8;;${link[3]}`, isOpen: link[2] !== "" } };
    controlHere.lastIndex = at;
    const control = controlHere.exec(text)?.[0];
    if (control === undefined) return undefined;
    return { kind: STYLE.test(control) ? Kind.Style : Kind.Control, text: control };
  }

  /** The numbers of a style sequence; `isOpaque` when they need not mean one style each. */
  function readStyle(text: string) {
    const [, introducer, body] = STYLE.exec(text)!;
    const codes = body.split(/[;:]/).map(digits => Number(digits.replace(/^0+/, "").slice(0, MOST_DIGITS)));
    return { introducer, codes, isOpaque: body.includes(":") || codes.length > MOST_PARAMETERS };
  }

  const isColor = (code: number) => code === Color.Foreground || code === Color.Background || code === Color.Underline;

  /** How many of the codes at `at` belong to one style: a colour brings its own parameters. */
  function styleLength(codes: readonly number[], at: number): number {
    if (!isColor(codes[at])) return 1;
    if (codes[at + 1] === Color.Indexed && at + 2 < codes.length) return 3;
    return codes[at + 1] === Color.Rgb && at + 4 < codes.length ? 5 : 1;
  }

  interface Style { slot: number; opening: string; closing: string }

  /** The styles that are on, one for each attribute, in the order they came. */
  class Styles {
    #active: readonly Style[] = [];

    copy(): Styles {
      const copy = new Styles();
      copy.#active = this.#active;
      return copy;
    }

    #start(code: number, opening: string) {
      const end = closingCode(code);
      const slot = SHARED_ENDS.has(end) ? code : end;
      const closing = end ? `\x1b[${end}m` : RESET;
      this.#active = this.#active.filter(style => style.slot !== slot).concat({ slot, opening, closing });
    }

    #end(code: number) {
      const closing = `\x1b[${code}m`;
      this.#active = code === 0 ? [] : this.#active.filter(style => style.closing !== closing);
    }

    apply(text: string) {
      const { introducer, codes, isOpaque } = readStyle(text);
      if (isOpaque) return this.#start(codes[0], text);
      let at = 0;
      while (at < codes.length) {
        const length = styleLength(codes, at);
        const code = codes[at];
        if (ENDING_CODES.has(code)) this.#end(code);
        else this.#start(code, `${introducer}${codes.slice(at, at + length).join(";")}m`);
        at += length;
      }
    }

    /** Whether a sequence only turns off what is on: the one kind that is kept behind the end. */
    isClosedBy(text: string): boolean {
      const { codes, isOpaque } = readStyle(text);
      if (isOpaque || codes.some(code => !ENDING_CODES.has(code))) return false;
      return codes.some(code => (code === 0 ? this.#active.length > 0 : this.#active.some(style => style.closing === `\x1b[${code}m`)));
    }

    get opening(): string { return this.#active.map(style => style.opening).join(""); }

    /** The last one first; an end that several share is written once. */
    get closing(): string {
      const ends = this.#active.map(style => style.closing);
      ends.reverse();
      return Array.from(new Set(ends)).join("");
    }
  }

  /** The clusters of a text, whose line breaks join nothing but each other. */
  class Clusters {
    readonly #isAmbiguousWide: boolean;
    readonly #breaks = new ClusterBreaks();
    #before: number | undefined;
    #cluster: InstanceType<typeof Cluster> | undefined;

    constructor(isAmbiguousWide: boolean) { this.#isAmbiguousWide = isAmbiguousWide; }

    /** The width of the cluster that `codePoint` ends by starting another, or undefined when it joins it. */
    add(codePoint: number): number | undefined {
      const packed = classify(codePoint);
      if (this.#cluster && !this.#isStart(codePoint, packed)) {
        this.#cluster.add(codePoint, packed);
        this.#before = codePoint;
        return undefined;
      }
      if (!this.#cluster) this.#breaks.restart(packed);
      const { width } = this;
      this.#cluster = new Cluster(codePoint, packed, this.#isAmbiguousWide);
      this.#before = codePoint;
      return width;
    }

    #isStart(codePoint: number, packed: number): boolean {
      const isBreak = (value: number | undefined) => value === Code.CarriageReturn || value === Code.LineFeed;
      if (!isBreak(this.#before) && !isBreak(codePoint)) return this.#breaks.next(packed);
      this.#breaks.restart(packed);
      return !(this.#before === Code.CarriageReturn && codePoint === Code.LineFeed);
    }

    get isEmpty(): boolean { return this.#cluster === undefined; }

    get width(): number { return this.#cluster?.width ?? 0; }
  }

  function totalWidth(text: string, isAmbiguousWide: boolean): number {
    const clusters = new Clusters(isAmbiguousWide);
    let width = 0;
    let at = 0;
    while (at < text.length) {
      const token = readToken(text, at);
      const codePoint = text.codePointAt(at)!;
      if (!token) width += clusters.add(codePoint) ?? 0;
      at += token ? token.text.length : String.fromCodePoint(codePoint).length;
    }
    return width + clusters.width;
  }

  /** Negative places count from the end. Undefined for an empty range. */
  function resolveRange(start: number, end: number, width: number): Range | undefined {
    const from = Math.max(0, start < 0 ? width + start : start);
    const to = Math.min(width, end < 0 ? width + end : end);
    return to > from ? { start: from, end: to, hasCutEnd: to < width } : undefined;
  }

  /** What was written when the columns that the ellipsis may take began. */
  interface Mark { length: number; styles: Styles; link: Link | undefined }

  class Slicer {
    readonly #text: string;
    readonly #ellipsis: string;
    readonly #ellipsisWidth: number;
    readonly #isAmbiguousWide: boolean;
    readonly #clusters: Clusters;
    readonly #hasCutStart: boolean;
    readonly #hasCutEnd: boolean | undefined;
    readonly #firstColumn: number;
    #start: number;
    #end: number;
    /** The end that was asked for: `#end` leaves room for an ellipsis in front of it. */
    readonly #limit: number;
    #startsWithEllipsis = false;
    #endsWithEllipsis = false;
    #mark: Mark | undefined;
    #styles = new Styles();
    #link: Link | undefined;
    #pending: Token[] = [];
    #written = "";
    #column = 0;
    #isInside = false;
    #isBehindLimit = false;
    #isCut = false;

    constructor(text: string, range: Range, ellipsis: string, isAmbiguousWide: boolean) {
      this.#text = text;
      this.#ellipsis = ellipsis;
      this.#ellipsisWidth = visibleWidth(ellipsis, isAmbiguousWide);
      this.#isAmbiguousWide = isAmbiguousWide;
      this.#clusters = new Clusters(isAmbiguousWide);
      this.#hasCutStart = range.start > 0;
      this.#hasCutEnd = range.hasCutEnd;
      this.#firstColumn = range.start;
      this.#start = range.start;
      this.#end = range.end;
      this.#reserveEllipsis();
      this.#limit = this.#isTentative ? range.end : this.#end;
    }

    /** Whether only the walk shows if something is cut at the end. */
    get #isTentative(): boolean { return this.#hasCutEnd === undefined && this.#endsWithEllipsis; }

    #reserveEllipsis() {
      const width = this.#ellipsisWidth;
      if (width === 0) return;
      if (this.#hasCutStart && width < this.#end - this.#start) {
        this.#startsWithEllipsis = true;
        this.#start += width;
      }
      const canBeCut = this.#hasCutEnd !== false && this.#end !== Infinity;
      if (canBeCut && width < this.#end - this.#start) {
        this.#endsWithEllipsis = true;
        this.#end -= width;
      }
    }

    slice(): string {
      const hasNoRoom = this.#ellipsisWidth > 0 && !this.#startsWithEllipsis && !this.#endsWithEllipsis;
      if (hasNoRoom && this.#hasCutEnd !== undefined && (this.#hasCutStart || this.#hasCutEnd)) return this.#ellipsis;
      let at = 0;
      while (at < this.#text.length && !this.#isCut) {
        const token = readToken(this.#text, at);
        const character = token ? token.text : String.fromCodePoint(this.#text.codePointAt(at)!);
        if (token) this.#addToken(token);
        else this.#addCharacter(character);
        at += character.length;
      }
      return this.#finish();
    }

    #addToken(token: Token) {
      if (this.#isInside) this.#pending.push(token);
      else this.#apply(token);
    }

    #apply({ kind, text, link }: Token) {
      if (kind === Kind.Style) this.#styles.apply(text);
      if (link) this.#link = link.isOpen ? link : undefined;
    }

    /** Writes the sequences since the last character: all of them, or behind the end those that close. */
    #flush(isBehindEnd: boolean) {
      for (const token of this.#pending) {
        if (isBehindEnd && !this.#isClosing(token)) continue;
        this.#apply(token);
        this.#written += token.text;
      }
      this.#pending = [];
    }

    #isClosing({ kind, text, link }: Token): boolean {
      if (kind === Kind.Style) return this.#styles.isClosedBy(text);
      return link !== undefined && !link.isOpen && this.#link !== undefined;
    }

    #addCharacter(character: string) {
      const codePoint = character.codePointAt(0)!;
      const finished = this.#clusters.add(codePoint);
      if (finished === undefined) return this.#joinCharacter(character);
      this.#column += finished;
      if (this.#column >= this.#limit) return this.#passLimit(codePoint);
      if (!this.#isInside && this.#column >= this.#start) this.#open();
      if (!this.#isInside) return;
      this.#flush(false);
      if (this.#isTentative && this.#column >= this.#end) this.#markEnd();
      this.#written += character;
    }

    #joinCharacter(character: string) {
      if (!this.#isInside || this.#isBehindLimit) return;
      this.#flush(false);
      this.#written += character;
    }

    /** A character of no width right at the limit cuts nothing yet, which only an ellipsis would show. */
    #passLimit(codePoint: number) {
      const isVisible = codePointWidth(codePoint, this.#isAmbiguousWide) > 0;
      this.#isBehindLimit = true;
      if (this.#ellipsisWidth > 0 && this.#column === this.#limit && !isVisible) return;
      this.#isCut = true;
      this.#flush(true);
    }

    #open() {
      this.#isInside = true;
      this.#written += this.#styles.opening + (this.#startsWithEllipsis ? this.#ellipsis : "") + (this.#link?.opening ?? "");
    }

    #markEnd() {
      this.#mark ??= { length: this.#written.length, styles: this.#styles.copy(), link: this.#link };
    }

    #finish(): string {
      const lastColumn = this.#column;
      if (!this.#isCut) this.#column += this.#clusters.width;
      const isCut = this.#isCut || this.#column > this.#limit;
      if (this.#isOnlyEllipsis(isCut, lastColumn)) return this.#ellipsis;
      if (!this.#isInside) return "";
      const dropped = isCut ? this.#mark : undefined;
      if (dropped) this.#dropTo(dropped);
      if (!this.#isCut && !dropped) this.#flush(this.#column >= this.#limit);
      const hasEllipsis = this.#endsWithEllipsis && (isCut || !this.#isTentative);
      return this.#written + (this.#link?.closing ?? "") + (hasEllipsis ? this.#ellipsis : "") + this.#styles.closing;
    }

    /** Something was cut, and the range has no room for more than the ellipsis. */
    #isOnlyEllipsis(isCut: boolean, lastColumn: number): boolean {
      if (this.#ellipsisWidth === 0) return false;
      if (this.#isInside && (this.#startsWithEllipsis || this.#endsWithEllipsis)) return false;
      const reachesStart = this.#column > this.#firstColumn || (!this.#clusters.isEmpty && lastColumn >= this.#firstColumn);
      return isCut || (this.#hasCutStart && reachesStart);
    }

    #dropTo({ length, styles, link }: Mark) {
      this.#written = this.#written.slice(0, length);
      this.#styles = styles;
      this.#link = link;
    }
  }

  function slicePlain(text: string, range: Range, ellipsis: string): string {
    let { start, end } = range;
    const hasStart = start > 0 && ellipsis.length < end - start;
    if (hasStart) start += ellipsis.length;
    const hasEnd = Boolean(range.hasCutEnd) && ellipsis.length < end - start;
    if (hasEnd) end -= ellipsis.length;
    const isCut = range.start > 0 || range.hasCutEnd;
    if (ellipsis !== "" && isCut && !hasStart && !hasEnd) return ellipsis;
    return (hasStart ? ellipsis : "") + text.slice(start, end) + (hasEnd ? ellipsis : "");
  }

  /** The range that `start` and `end` name; the width of the whole text is measured only for places from its end. */
  function rangeOf(text: string, start: number, end: number, isAmbiguousWide: boolean): Range | undefined {
    if (start < 0 || end < 0) {
      const range = resolveRange(start, end, totalWidth(text, isAmbiguousWide));
      // Up to the last column, the characters and sequences of no width behind it belong to the slice.
      return range && (range.hasCutEnd ? range : { ...range, end: Infinity });
    }
    const most = text.length * 2;
    if (start > most) return undefined;
    if (end > most) return { start, end: Infinity, hasCutEnd: false };
    return end > start ? { start, end, hasCutEnd: undefined } : undefined;
  }

  const isObject = (value: unknown): value is Record<string, unknown> => Object(value) === value;

  /** The ellipsis and the width of ambiguous characters: in place, as one value, or in an object. */
  function readOptions(third: unknown, fourth: unknown) {
    if (typeof third === "boolean") return { ellipsis: "", isAmbiguousWide: !third };
    if (isObject(third)) {
      const { ellipsis, ambiguousIsNarrow } = third;
      return { ellipsis: typeof ellipsis === "string" ? ellipsis : "", isAmbiguousWide: ambiguousIsNarrow !== undefined && !ambiguousIsNarrow };
    }
    const hasFourth = third === undefined || typeof third === "string";
    return { ellipsis: typeof third === "string" ? third : "", isAmbiguousWide: hasFourth && fourth === false };
  }

  const place = (value: unknown, fallback: number) => (value === undefined ? fallback : Math.trunc(value as number) || 0);

  return function sliceAnsi(input: unknown, from?: unknown, to?: unknown, third?: unknown, fourth?: unknown): string {
    const text = String(input);
    if (text === "") return text;
    const start = place(from, 0);
    const end = place(to, Infinity);
    const { ellipsis, isAmbiguousWide } = readOptions(third, fourth);
    if (start === 0 && end === Infinity && ellipsis === "") return text;
    if (PLAIN.test(text) && PLAIN.test(ellipsis)) {
      const range = resolveRange(start, end, text.length);
      return range ? slicePlain(text, range, ellipsis) : "";
    }
    const range = rangeOf(text, start, end, isAmbiguousWide);
    return range ? new Slicer(text, range, ellipsis, isAmbiguousWide).slice() : "";
  };
})
