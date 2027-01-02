// Bun.wrapAnsi, after Bun's src/jsc/bindings/wrapAnsi.cpp: text with escape sequences broken into rows
// of so many columns, with its colours and links closed and opened again around each break.
(function (internal: BunWasm.Internal) {
  "use strict";
  const { Boolean } = internal.primordials;
  const { ClusterBreaks, afterSequence, afterSequences, classify, closingCode, codePointWidth, visibleWidth } = internal.require("text_width");
  /* oxlint-disable no-control-regex -- Escape sequences are made of control characters. */
  const INTRODUCER = /[\x1b\x90\x98\x9b\x9d-\x9f]/g;
  const LINE_BREAK = /\r\n|\r|\n/;
  // One sequence, and what it says: a single style code, or the parameters and address of a link.
  const STYLE = /^(?:\x1b\[|\x9b)(\d*)m$/;
  const LINK = /^(?:\x1b\]|\x9d)8;([^;]*;[^]*?)(?:\x1b\\|[\x07\x9c])$/;
  /* oxlint-enable no-control-regex */
  const Style = { Reset: 0, DefaultColor: 39 } as const;
  const SPACE = " ".charCodeAt(0);
  const LAST_ASCII = 0x7f;

  interface Options { hard: boolean; wordWrap: boolean; trim: boolean; isAmbiguousWide: boolean }

  /** The next introducer of a sequence, for places asked in order: the text is scanned once. */
  class Introducers {
    readonly #text: string;
    #found = -1;

    constructor(text: string) { this.#text = text; }

    before(limit: number, from: number): number {
      if (this.#found < from) {
        INTRODUCER.lastIndex = from;
        this.#found = INTRODUCER.exec(this.#text)?.index ?? Infinity;
      }
      return this.#found < limit ? this.#found : -1;
    }
  }

  /** The words of a line: a space inside a sequence, as in the address of a link, separates none. */
  function words(line: string): string[] {
    const introducers = new Introducers(line);
    const found: string[] = [];
    let start = 0;
    while (start <= line.length) {
      const end = wordEnd(line, start, introducers);
      found.push(line.slice(start, end));
      start = end + 1;
    }
    return found;
  }

  function wordEnd(line: string, start: number, introducers: Introducers): number {
    const spaceAfter = (at: number) => {
      const space = line.indexOf(" ", at);
      return space < 0 ? line.length : space;
    };
    let space = spaceAfter(start);
    let at = introducers.before(space, start);
    while (at >= 0) {
      const after = afterSequences(line, at);
      if (after > space) space = spaceAfter(after);
      at = introducers.before(space, after);
    }
    return space;
  }

  /** Whether `word` keeps its own width behind `before`: no mark at its start joins that character. */
  function standsAlone(before: string, word: string): boolean {
    const start = afterSequences(word, 0);
    if (start >= word.length) return true;
    const codePoint = word.codePointAt(start)!;
    if (before !== " ") return before.charCodeAt(0) <= LAST_ASCII && codePoint <= LAST_ASCII;
    if (codePoint <= LAST_ASCII) return true;
    const breaks = new ClusterBreaks();
    breaks.next(classify(SPACE));
    return breaks.next(classify(codePoint));
  }

  class Row {
    text = "";
    #trimmed = 0;
    #isTrimmed = false;

    /** Drops the spaces that the row starts with, around its sequences, and says how many columns they took. */
    trimStart(): number {
      if (this.#isTrimmed) return 0;
      let kept = this.text.slice(0, this.#trimmed);
      let at = this.#trimmed;
      let removed = 0;
      while (at < this.text.length) {
        const after = afterSequences(this.text, at);
        kept += this.text.slice(at, after);
        const character = this.text[after];
        at = after;
        if (character !== " " && character !== "\t") break;
        if (character === " ") removed++;
        at++;
      }
      this.#isTrimmed = at < this.text.length;
      this.#trimmed = kept.length;
      this.text = kept + this.text.slice(at);
      return removed;
    }

    /** Drops the spaces behind the last word that shows; sequences and marks of no width stay. */
    trimEnd(isAmbiguousWide: boolean) {
      let end = 0;
      let visibleEnd = 0;
      for (const word of words(this.text)) {
        end += word.length;
        if (visibleWidth(word, isAmbiguousWide) > 0) visibleEnd = end;
        end++;
      }
      if (visibleEnd === this.text.length) return;
      this.text = this.text.slice(0, visibleEnd) + withoutSpaces(this.text.slice(visibleEnd));
    }
  }

  function withoutSpaces(text: string): string {
    let kept = "";
    let at = 0;
    while (at < text.length) {
      const after = afterSequences(text, at);
      kept += text.slice(at, after);
      if (after < text.length && text[after] !== " ") kept += text[after];
      at = after + 1;
    }
    return kept;
  }

  class LineWrapper {
    readonly rows: Row[] = [new Row()];
    readonly #columns: number;
    readonly #options: Options;
    /** The width of the last row, or undefined when it has to be measured. */
    #width: number | undefined = 0;

    constructor(columns: number, options: Options) {
      this.#columns = columns;
      this.#options = options;
    }

    get #last(): Row { return this.rows[this.rows.length - 1]; }

    #measure(): number { return visibleWidth(this.#last.text, this.#options.isAmbiguousWide); }

    add(word: string, isFirst: boolean) {
      const { hard, wordWrap, trim, isAmbiguousWide } = this.#options;
      const removed = trim ? this.#last.trimStart() : 0;
      const known = this.#width === undefined ? this.#measure() : Math.max(0, this.#width - removed);
      const { width, before } = isFirst ? { width: known, before: " " } : this.#separate(known);
      const wordWidth = visibleWidth(word, isAmbiguousWide);
      if (hard && wordWidth > this.#columns) return this.#breakLongWord(word, width, wordWidth);
      const isTooLong = width + wordWidth > this.#columns;
      const needsRow = isTooLong && width > 0 && wordWidth > 0;
      if (needsRow && !wordWrap && width < this.#columns) return this.#breakWord(word);
      if (needsRow) this.rows.push(new Row());
      const rowWidth = needsRow ? 0 : width;
      if (rowWidth + wordWidth > this.#columns && !wordWrap) return this.#breakWord(word);
      this.#last.text += word;
      this.#width = standsAlone(before, word) ? rowWidth + wordWidth : undefined;
    }

    /** The space before a word that is not the line's first, which may start a row of its own. */
    #separate(width: number): { width: number; before: string } {
      const { wordWrap, trim } = this.#options;
      const isFull = width >= this.#columns && (!wordWrap || !trim);
      if (isFull) this.rows.push(new Row());
      const rowWidth = isFull ? 0 : width;
      if (rowWidth === 0 && trim) return { width: 0, before: this.#last.text.at(-1) ?? " " };
      this.#last.text += " ";
      return { width: rowWidth + 1, before: " " };
    }

    /** A word longer than a row starts on the next one when that saves a break. */
    #breakLongWord(word: string, width: number, wordWidth: number) {
      const columns = this.#columns;
      const remaining = Math.max(0, columns - width);
      const breaksHere = 1 + (wordWidth > remaining ? Math.floor((wordWidth - remaining - 1) / columns) : 0);
      const breaksOnNextRow = Math.floor((wordWidth - 1) / columns);
      if (breaksOnNextRow < breaksHere) this.rows.push(new Row());
      this.#breakWord(word);
    }

    #breakWord(word: string) {
      let width = this.#measure();
      let at = 0;
      while (at < word.length) {
        const after = afterSequences(word, at);
        this.#last.text += word.slice(at, after);
        at = after;
        if (at >= word.length) break;
        const codePoint = word.codePointAt(at)!;
        const character = String.fromCodePoint(codePoint);
        const characterWidth = codePointWidth(codePoint, this.#options.isAmbiguousWide);
        if (width + characterWidth > this.#columns) width = this.#startRow();
        this.#last.text += character;
        width += characterWidth;
        at += character.length;
        if (width === this.#columns && at < word.length) width = this.#startRow();
      }
      if (width === 0) this.#joinSequences();
      this.#width = undefined;
    }

    #startRow(): 0 {
      this.rows.push(new Row());
      return 0;
    }

    /** A last row of nothing but sequences belongs to the row before it. */
    #joinSequences() {
      if (this.rows.length === 1 || this.#last.text === "") return;
      const { text } = this.rows.pop()!;
      this.#last.text += text;
    }
  }

  /** The style and the link that are open where a row ends, over the rows of one line. */
  class OpenStyles {
    #style: number | undefined;
    #link: string | undefined;

    read(row: string) {
      const introducers = new Introducers(row);
      let at = introducers.before(row.length, 0);
      while (at >= 0) {
        const after = afterSequences(row, at);
        this.#readSequences(row.slice(at, after));
        at = introducers.before(row.length, after);
      }
    }

    #readSequences(text: string) {
      let start = 0;
      while (start < text.length) {
        const end = afterSequence(text, start);
        this.#readSequence(text.slice(start, end));
        start = end;
      }
    }

    #readSequence(sequence: string) {
      const style = STYLE.exec(sequence);
      if (style) {
        const code = Number(style[1]);
        this.#style = code === Style.Reset || code === Style.DefaultColor ? undefined : code;
        return;
      }
      const link = LINK.exec(sequence)?.[1];
      if (link !== undefined) this.#link = link.indexOf(";") === link.length - 1 ? undefined : link;
    }

    get closing(): string {
      const code = closingCode(this.#style ?? Style.Reset);
      return (this.#link === undefined ? "" : "\x1b]8;;\x07") + (code ? `\x1b[${code}m` : "");
    }

    get opening(): string {
      const isClosed = closingCode(this.#style ?? Style.Reset) === 0;
      return (isClosed ? "" : `\x1b[${this.#style}m`) + (this.#link === undefined ? "" : `\x1b]8;${this.#link}\x07`);
    }
  }

  function joinRows(rows: readonly Row[]): string {
    const styles = new OpenStyles();
    let joined = rows[0].text;
    for (let at = 1; at < rows.length; at++) {
      styles.read(rows[at - 1].text);
      joined += `${styles.closing}\n${styles.opening}${rows[at].text}`;
    }
    return joined;
  }

  function wrapLine(line: string, columns: number, options: Options): string {
    if (options.trim && /^[ \t]*$/.test(line)) return "";
    const wrapper = new LineWrapper(columns, options);
    words(line).forEach((word, index) => wrapper.add(word, index === 0));
    if (options.trim) for (const row of wrapper.rows) row.trimEnd(options.isAmbiguousWide);
    return joinRows(wrapper.rows);
  }

  function readOptions(given: unknown): Options {
    if (Object(given) !== given) return { hard: false, wordWrap: true, trim: true, isAmbiguousWide: false };
    const { hard, wordWrap, trim, ambiguousIsNarrow } = given as Record<string, unknown>;
    return { hard: Boolean(hard), wordWrap: wordWrap !== false, trim: trim !== false, isAmbiguousWide: ambiguousIsNarrow !== undefined && !ambiguousIsNarrow };
  }

  return function wrapAnsi(input: unknown, columnCount?: unknown, given?: unknown): string {
    const text = String(input);
    if (text === "") return text;
    const columns = columnCount === undefined ? 0 : Math.trunc(columnCount as number);
    const options = readOptions(given);
    if (!(columns > 0) || columns === Infinity) return text;
    return text.split(LINE_BREAK).map(line => wrapLine(line, columns, options)).join("\n");
  };
})
