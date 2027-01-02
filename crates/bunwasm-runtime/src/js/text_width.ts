// How many columns text takes in a terminal, and which characters belong to an escape sequence, after
// Bun's src/jsc/bindings/stringWidth.cpp and ANSIHelpers.h. Loaded with the first text that is not
// plain ASCII.
(function (internal: BunWasm.Internal) {
  "use strict";
  const { Boolean } = internal.primordials;
  const table = internal.require("text_width_table");
  const DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const DIGIT_BITS = 5;
  const MORE = 1 << DIGIT_BITS;

  /** A class packs a break class, two bits of width and the Emoji property, as Bun's table does. */
  const BREAK_MASK = 0x1f;
  const WIDTH_SHIFT = 5;
  const WIDTH_MASK = 0x3;
  const EMOJI_BIT = 0x80;
  const NARROW = 1 << WIDTH_SHIFT;
  const Width = { Zero: 0, Narrow: 1, Wide: 2, Ambiguous: 3 } as const;
  const CodePoint = { Copyright: 0xa9, Registered: 0xae, ZeroWidthJoiner: 0x200d, Keycap: 0x20e3, TextStyle: 0xfe0e, EmojiStyle: 0xfe0f } as const;
  const Break = {
    Prepend: 1, RegionalIndicator: 2, SpacingMark: 3, L: 4, V: 5, T: 6, LV: 7, LVT: 8, Joiner: 9, NonJoiner: 10,
    Pictographic: 11, ModifierBase: 12, Modifier: 13, IndicExtend: 14, IndicLinker: 15, IndicConsonant: 16,
  } as const;
  const State = { Default: 0, RegionalIndicator: 1, Pictographic: 2, IndicConsonant: 3, IndicLinker: 4 } as const;
  type State = (typeof State)[keyof typeof State];

  const { starts, packed } = decodeTable();

  function decodeTable() {
    const starts: number[] = [];
    const packed: number[] = [];
    let next = 0;
    for (let at = 0; at < table.runs.length;) {
      starts.push(next);
      packed.push(table.classes[DIGITS.indexOf(table.runs[at++])]);
      let shift = 0;
      let digit = MORE;
      while (digit & MORE) {
        digit = DIGITS.indexOf(table.runs[at++]);
        next += (digit & (MORE - 1)) << shift;
        shift += DIGIT_BITS;
      }
      next++;
    }
    return { starts: Uint32Array.from(starts), packed: Uint8Array.from(packed) };
  }

  function classify(codePoint: number): number {
    if (codePoint >= 0x20 && codePoint < 0x7f) return NARROW;
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle] <= codePoint) low = middle;
      else high = middle - 1;
    }
    return packed[low];
  }

  function widthOf(packed: number, isAmbiguousWide: boolean): number {
    const width = (packed >> WIDTH_SHIFT) & WIDTH_MASK;
    if (width !== Width.Ambiguous) return width;
    return isAmbiguousWide ? Width.Wide : Width.Narrow;
  }

  const codePointWidth = (codePoint: number, isAmbiguousWide: boolean) => widthOf(classify(codePoint), isAmbiguousWide);

  const isIndicExtend = (value: number) => value === Break.IndicExtend || value === Break.Joiner;
  const isExtend = (value: number) => value === Break.NonJoiner || value === Break.IndicExtend || value === Break.IndicLinker;
  const isPictographic = (value: number) => value === Break.Pictographic || value === Break.ModifierBase;
  const isEmojiPart = (value: number) => isExtend(value) || value === Break.Joiner || isPictographic(value) || value === Break.Modifier;
  const isIndicPart = (value: number) => value === Break.IndicConsonant || value === Break.IndicLinker || isIndicExtend(value);

  function isHangulPair(before: number, after: number): boolean {
    if (before === Break.L) return after === Break.L || after === Break.V || after === Break.LV || after === Break.LVT;
    if (before === Break.LV || before === Break.V) return after === Break.V || after === Break.T;
    return (before === Break.LVT || before === Break.T) && after === Break.T;
  }

  /** Where one cluster ends and the next begins: UAX #29, with the state that a run of code points leaves. */
  class ClusterBreaks {
    #before = 0;
    #state: State = State.Default;

    /** Whether a cluster starts at a code point of class `packed`, which follows the last one given. */
    next(packed: number): boolean {
      const before = this.#before;
      const after = packed & BREAK_MASK;
      this.#before = after;
      this.#forget(before, after);
      if (isHangulPair(before, after) || after === Break.SpacingMark || before === Break.Prepend) return false;
      if (this.#joinsIndic(before, after) || this.#joinsEmoji(before, after)) return false;
      if (before === Break.RegionalIndicator && after === Break.RegionalIndicator) return this.#endsFlag();
      return !isExtend(after) && after !== Break.Joiner;
    }

    /** After a line break, which nothing joins. */
    restart(packed: number) {
      this.#before = packed & BREAK_MASK;
      this.#state = State.Default;
    }

    #forget(before: number, after: number) {
      const isFlag = before === Break.RegionalIndicator && after === Break.RegionalIndicator;
      const isEmoji = isEmojiPart(before) && isEmojiPart(after);
      const isIndic = isIndicPart(before) && isIndicPart(after);
      const keeps = [true, isFlag, isEmoji, isIndic, isIndic][this.#state];
      if (!keeps) this.#state = State.Default;
    }

    #joinsIndic(before: number, after: number): boolean {
      const isOpen = before === Break.IndicConsonant || this.#state === State.IndicConsonant;
      if (isOpen && after === Break.IndicLinker) return this.#join(State.IndicLinker);
      if (isOpen && isIndicExtend(after)) return this.#join(State.IndicConsonant);
      if (before === Break.IndicConsonant) return false;
      if (this.#state === State.IndicLinker) {
        if (after === Break.IndicLinker || isIndicExtend(after)) return true;
        this.#state = State.Default;
        return after === Break.IndicConsonant;
      }
      if (this.#state === State.IndicConsonant) this.#state = State.Default;
      return false;
    }

    #joinsEmoji(before: number, after: number): boolean {
      const isJoining = isExtend(after) || after === Break.Joiner;
      if (isPictographic(before)) {
        const isModified = before === Break.ModifierBase && after === Break.Modifier;
        return (isJoining || isModified) && this.#join(State.Pictographic);
      }
      if (this.#state !== State.Pictographic) return false;
      if ((isExtend(before) || before === Break.Modifier) && isJoining) return true;
      this.#state = State.Default;
      return before === Break.Joiner && isPictographic(after);
    }

    #endsFlag(): boolean {
      const isFirst = this.#state === State.Default;
      this.#state = isFirst ? State.RegionalIndicator : State.Default;
      return !isFirst;
    }

    #join(state: State): true {
      this.#state = state;
      return true;
    }
  }

  const isRegionalIndicator = (codePoint: number) => codePoint >= 0x1f1e6 && codePoint <= 0x1f1ff;
  const isSkinTone = (codePoint: number) => codePoint >= 0x1f3fb && codePoint <= 0x1f3ff;

  /** The width of one cluster: what its code points say of it together. */
  class Cluster {
    readonly #isAmbiguousWide: boolean;
    readonly #first: number;
    readonly #baseWidth: number;
    readonly #isEmoji: boolean;
    #sum = 0;
    #count = 0;
    #isFlag = false;
    #isKeycap = false;
    #isToned = false;
    #isJoined = false;
    #hasTextStyle = false;
    #hasEmojiStyle = false;

    constructor(codePoint: number, packed: number, isAmbiguousWide: boolean) {
      this.#isAmbiguousWide = isAmbiguousWide;
      this.#first = codePoint;
      this.#baseWidth = widthOf(packed, isAmbiguousWide);
      this.#isEmoji = (packed & EMOJI_BIT) !== 0;
      this.add(codePoint, packed);
      // A style selector says how the character before it looks.
      this.#hasTextStyle = false;
      this.#hasEmojiStyle = false;
    }

    add(codePoint: number, packed: number) {
      this.#count++;
      this.#sum += widthOf(packed, this.#isAmbiguousWide);
      this.#isFlag ||= isRegionalIndicator(codePoint);
      this.#isKeycap ||= codePoint === CodePoint.Keycap;
      this.#isToned ||= isSkinTone(codePoint);
      this.#isJoined ||= codePoint === CodePoint.ZeroWidthJoiner;
      this.#hasTextStyle ||= codePoint === CodePoint.TextStyle;
      this.#hasEmojiStyle ||= codePoint === CodePoint.EmojiStyle;
    }

    get width(): number {
      if (this.#isFlag && this.#count > 1) return Width.Wide;
      if (this.#isKeycap) return Width.Wide;
      if (this.#isFlag) return Width.Narrow;
      if (this.#isEmoji && (this.#isToned || this.#isJoined)) return Width.Wide;
      if (this.#hasTextStyle || this.#hasEmojiStyle) return this.#styledWidth();
      return this.#sum;
    }

    #styledWidth(): number {
      const canBeEmoji = this.#isEmoji || this.#first === CodePoint.Copyright || this.#first === CodePoint.Registered;
      return this.#hasEmojiStyle && canBeEmoji ? Width.Wide : this.#baseWidth;
    }
  }

  // ECMA-48's grammar as a VT500 reads it: ESC in a sequence starts the next one, and CAN, SUB and ST end it.
  /* oxlint-disable no-control-regex -- Escape sequences are made of control characters. */
  const CSI = /(?:\x1b\[|\x9b)[^\x40-\x7e\x18\x1a\x9c\x1b]*(?:[\x40-\x7e\x18\x1a\x9c]|(?=\x1b)|$)/;
  const OSC = /(?:\x1b\]|\x9d)[^\x07\x18\x1a\x9c\x1b]*(?:\x1b\\|[\x07\x18\x1a\x9c]|(?=\x1b)|$)/;
  const CONTROL_STRING = /(?:\x1b[PX^_]|[\x90\x98\x9e\x9f])[^\x18\x1a\x9c\x1b]*(?:\x1b\\|[\x18\x1a\x9c]|(?=\x1b)|$)/;
  const SHORT = /\x1b(?:[\x20-\x2f](?:(?=\x1b)|[^]|$)|[\x18\x1a\x30-\x7e\x9c])?/;
  const PLAIN = /^[\x20-\x7e]*$/;
  const INTRODUCER = /[\x1b\x90\x98\x9b\x9d-\x9f]/;
  // Marks whose East Asian Width is Wide or Ambiguous: for Node that comes before their being marks.
  const WIDE_ALONE = /[\u302a-\u302d\u3099\u309a\u{16fe4}\u{1f1e6}-\u{1f1ff}]/u;
  // oxlint-disable-next-line no-misleading-character-class -- A range of single marks and selectors, not a joined character.
  const AMBIGUOUS_ALONE = /[\xad\u0300-\u036f\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/u;
  const ZERO_WIDTH = /[\p{Cc}\p{Cf}\p{Me}\p{Mn}\p{Emoji_Modifier}]/u;
  /* oxlint-enable no-control-regex */
  const SOFT_HYPHEN = 0xad;
  const SEQUENCE = [CSI, OSC, CONTROL_STRING, SHORT].map(part => part.source).join("|");
  const everySequence = new RegExp(SEQUENCE, "g");
  const sequenceHere = new RegExp(SEQUENCE, "y");

  const isIntroducer = (text: string, at: number) => INTRODUCER.test(text[at]);

  /** Where the escape sequence that starts at `at` ends; `at` itself when none does. */
  function afterSequence(text: string, at: number): number {
    if (at >= text.length || !isIntroducer(text, at)) return at;
    sequenceHere.lastIndex = at;
    return at + sequenceHere.exec(text)![0].length;
  }

  /** The same for a row of sequences without text between them. */
  function afterSequences(text: string, at: number): number {
    let end = at;
    for (let next = afterSequence(text, end); next > end; next = afterSequence(text, end)) end = next;
    return end;
  }

  const strip = (text: string) => (INTRODUCER.test(text) ? text.replace(everySequence, "") : text);

  const isSurrogate = (codePoint: number) => codePoint >= 0xd800 && codePoint <= 0xdfff;

  function clusteredWidth(text: string, isAmbiguousWide: boolean): number {
    const breaks = new ClusterBreaks();
    let cluster: Cluster | undefined;
    let width = 0;
    for (const character of text) {
      const codePoint = character.codePointAt(0)!;
      // Half of a pair shows nothing and joins nothing.
      if (isSurrogate(codePoint)) continue;
      const packed = classify(codePoint);
      const isStart = breaks.next(packed);
      if (cluster && !isStart) {
        cluster.add(codePoint, packed);
        continue;
      }
      width += cluster?.width ?? 0;
      cluster = new Cluster(codePoint, packed, isAmbiguousWide);
    }
    return width + (cluster?.width ?? 0);
  }

  /** The columns of `text`, whose escape sequences take none. */
  function visibleWidth(text: string, isAmbiguousWide: boolean): number {
    if (PLAIN.test(text)) return text.length;
    return clusteredWidth(strip(text), isAmbiguousWide);
  }

  /** Node's rule, for each code point alone. */
  function nodeWidth(character: string, isAmbiguousWide: boolean): number {
    const codePoint = character.codePointAt(0)!;
    const width = codePointWidth(codePoint, isAmbiguousWide);
    if (width === Width.Wide || WIDE_ALONE.test(character)) return Width.Wide;
    if (isAmbiguousWide && AMBIGUOUS_ALONE.test(character)) return Width.Wide;
    return codePoint !== SOFT_HYPHEN && ZERO_WIDTH.test(character) ? Width.Zero : Width.Narrow;
  }

  /** Bun's option parsers leave the default for undefined, null and an empty string. */
  function flag(options: object, name: string, fallback: boolean): boolean {
    const value = (options as Record<string, unknown>)[name];
    return value === undefined || value === null || value === "" ? fallback : Boolean(value);
  }

  function stringWidth(input: unknown, options?: unknown): number {
    if (input === undefined) return 0;
    const text = String(input);
    const given = Object(options) === options ? (options as object) : {};
    const isAmbiguousWide = !flag(given, "ambiguousIsNarrow", true);
    const measured = flag(given, "countAnsiEscapeCodes", false) ? text : strip(text);
    if (!flag(given, "perCodePoint", false)) return clusteredWidth(measured, isAmbiguousWide);
    return Array.from(measured).reduce((sum, character) => sum + nodeWidth(character, isAmbiguousWide), 0);
  }

  /** The code that ends the style `code` starts, or 0 for one that no code ends alone. */
  function closingCode(code: number): number {
    const isColor = (base: number) => (code >= base && code <= base + 8) || (code >= base + 60 && code <= base + 67);
    if (isColor(30)) return 39;
    if (isColor(40)) return 49;
    return CLOSING_CODES[code] ?? 0;
  }

  const CLOSING_CODES: Readonly<Record<number, number>> = {
    1: 22, 2: 22, 3: 23, 20: 23, 4: 24, 21: 24, 5: 25, 6: 25, 7: 27, 8: 28, 9: 29, 51: 54, 52: 54, 53: 55, 58: 59, 73: 75, 74: 75,
  };

  return { PLAIN, ClusterBreaks, Cluster, classify, codePointWidth, afterSequence, afterSequences, strip, visibleWidth, stringWidth, closingCode };
})
