// Shared by the mounted preview service worker (sw-routing.ts) and the preview-origin one
// (preview-origin/sw-core.ts): both put one script first in every HTML document they serve.

const BYTE_ORDER_MARK = "\u00ef\u00bb\u00bf";
const WHITE_SPACE = "\t\n\f\r ";
const GREATER_THAN = 62;
/** Where the reader is, in the part of a document that may come before its content. */
const Part = { Between: "between", Comment: "comment", Declaration: "declaration", Doctype: "doctype" } as const;
type Part = (typeof Part)[keyof typeof Part];
/** `<?xml ...?>` is a comment to HTML, one that ends at the first `>`. */
const OPENINGS = new Map<string, Part>([["<!--", Part.Comment], ["<?", Part.Declaration], ["<!doctype", Part.Doctype]]);
/** What comes before the `>` that closes a comment: `--` or `--!`, or nothing or `-` right at its start. */
const COMMENT_END = /^-?$|--!?$/;

/**
 * Finds the place for a script: after the doctype, or before the first content of a page without
 * one. It reads each byte once and keeps only a few characters, however long a comment gets.
 */
class Prologue {
  private part: Part = Part.Between;
  private first = true;
  /** The start of a byte order mark or an opening, as long as it can still become one. */
  private opening = "";
  /** The last three characters of the open comment. */
  private ending = "";

  /** How many of the bytes read last may turn out to be content: eight at most. */
  get undecided(): number { return this.opening.length; }
  /** A comment or doctype is open. A script put here would be part of it. */
  get open(): boolean { return this.part !== Part.Between; }

  /** Reads on. `bytes` begins with the undecided ones. Returns the script's offset in it, or null if it comes later. */
  read(bytes: Uint8Array): number | null {
    let at = this.opening.length;
    while (at < bytes.length) {
      if (this.part === Part.Between) {
        const character = String.fromCharCode(bytes[at++]!);
        if (!this.between(character)) return at - this.opening.length;
        continue;
      }
      const doctype = this.part === Part.Doctype;
      at = this.inside(bytes, at);
      if (doctype && !this.open) return at;
    }
    return null;
  }

  /** Whether `character` can come before a doctype, after the characters read so far. */
  private between(character: string): boolean {
    const { first } = this;
    this.first = false;
    if (this.opening === "" && WHITE_SPACE.includes(character)) return true;
    this.opening += character;
    // A byte order mark counts only as the very first bytes.
    if (first && BYTE_ORDER_MARK.startsWith(this.opening)) {
      this.first = this.opening !== BYTE_ORDER_MARK;
      if (!this.first) this.opening = "";
      return true;
    }
    const opening = this.opening.toLowerCase();
    const part = OPENINGS.get(opening);
    if (!part) return Array.from(OPENINGS.keys()).some(known => known.startsWith(opening));
    this.part = part;
    this.opening = "";
    this.ending = "";
    return true;
  }

  /** Moves past the next `>`, or to the end of `bytes`. */
  private inside(bytes: Uint8Array, from: number): number {
    const found = bytes.indexOf(GREATER_THAN, from);
    const end = found < 0 ? bytes.length : found;
    this.ending = (this.ending + String.fromCharCode(...bytes.subarray(Math.max(from, end - 3), end))).slice(-3);
    if (found < 0) return end;
    if (this.part !== Part.Comment || COMMENT_END.test(this.ending)) this.part = Part.Between;
    else this.ending = `${this.ending}>`.slice(-3);
    return end + 1;
  }
}

function join(first: Uint8Array<ArrayBuffer>, second: Uint8Array): Uint8Array {
  if (first.length === 0) return second;
  const out = new Uint8Array(first.length + second.length);
  out.set(first);
  out.set(second, first.length);
  return out;
}

/**
 * Inserts `markup` right after the doctype, before any application script can run. Everything ahead
 * of that place goes out as it arrives. A page that ends inside a comment or doctype gets no markup.
 */
export function insertAfterDoctype(stream: ReadableStream<Uint8Array>, markup: string): ReadableStream<Uint8Array> {
  const prologue = new Prologue();
  const script = new TextEncoder().encode(markup);
  let held = new Uint8Array();
  let placed = false;
  return stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (placed) { controller.enqueue(chunk); return; }
      const bytes = join(held, chunk);
      const offset = prologue.read(bytes);
      const decided = offset ?? bytes.length - prologue.undecided;
      if (decided > 0) controller.enqueue(bytes.subarray(0, decided));
      if (offset === null) { held = bytes.slice(decided); return; }
      placed = true;
      controller.enqueue(script);
      if (offset < bytes.length) controller.enqueue(bytes.subarray(offset));
    },
    flush(controller) {
      if (placed || prologue.open) return;
      controller.enqueue(script);
      controller.enqueue(held);
    },
  }));
}
