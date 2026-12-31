// Shared by the mounted preview service worker (sw-routing.ts) and the preview-origin one
// (preview-origin/sw-core.ts): both put one script first in every HTML document they serve.

// Documents are read here as windows-1252, which makes one character of every byte: an offset in
// the text is an offset in the bytes, whatever the document's own encoding is.
const BYTE_ORDER_MARK = "\u00ef\u00bb\u00bf";
/** What HTML allows ahead of a doctype: white space and complete comments, `<?xml ...?>` among them. */
const BEFORE_DOCTYPE = /^(?:[\t\n\f\r ]+|<!--(?:-?>|[\s\S]*?--!?>)|<\?[^>]*>)*/;
const DOCTYPE = /^<!doctype[^>]*>/i;
const OPENINGS = ["<!--", "<!doctype", "<?"];

/** The earliest place for a script: a byte order mark counts only as the very first bytes. */
function firstOffset(text: string): number {
  return text.startsWith(BYTE_ORDER_MARK) ? BYTE_ORDER_MARK.length : 0;
}

/** Where the script goes in a document that begins with `text`, or null while later bytes can still change that. */
function scriptOffset(text: string): number | null {
  if (BYTE_ORDER_MARK.startsWith(text)) return null;
  const first = firstOffset(text);
  const before = first + (BEFORE_DOCTYPE.exec(text.slice(first))?.[0].length ?? 0);
  const rest = text.slice(before);
  const doctype = DOCTYPE.exec(rest);
  if (doctype) return before + doctype[0].length;
  const start = rest.slice(0, "<!doctype".length).toLowerCase();
  const undecided = OPENINGS.some(opening => opening.startsWith(start) || start.startsWith(opening));
  return undecided ? null : first;
}

/** Inserts `markup` right after the doctype, before any application script can run. */
export function insertAfterDoctype(stream: ReadableStream<Uint8Array>, markup: string): ReadableStream<Uint8Array> {
  const reader = stream.getReader();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const chunks: Uint8Array[] = [];
      const decoder = new TextDecoder("windows-1252");
      let text = "";
      let offset: number | null = null;
      while (offset === null) {
        const { value, done } = await reader.read();
        if (done) break;
        chunks.push(value);
        text += decoder.decode(value);
        offset = scriptOffset(text);
      }
      offset ??= firstOffset(text);
      const initial = new Uint8Array(text.length);
      let at = 0;
      for (const chunk of chunks) { initial.set(chunk, at); at += chunk.length; }
      controller.enqueue(initial.subarray(0, offset));
      controller.enqueue(new TextEncoder().encode(markup));
      controller.enqueue(initial.subarray(offset));
    },
    async pull(controller) {
      const { value, done } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel(reason) { return reader.cancel(reason); },
  });
}
