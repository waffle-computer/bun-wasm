// The messages of a channel to another program, one line each, whose text leaves and arrives in pieces. Each
// character is looked at once, however many pieces a line takes.
(function (): BunWasm.MessageLines {
  "use strict";
  /** A write copies all that is left of its text, however little the pipe takes, so a long line is cut into texts of this length. */
  const PIECE = 256 * 2 ** 10;
  const LONGEST_TEXT = 160 * 2 ** 20;
  /** Where the piece that begins here ends. The two halves of a character stay together. */
  function pieceEnd(line: string, begin: number) {
    const end = begin + PIECE, isHalf = (line.charCodeAt(end - 1) & 0xfc00) === 0xd800;
    return isHalf ? end - 1 : end;
  }
  return {
    LONGEST_TEXT,
    TOO_LARGE: `The message is too large: as text it has more than ${LONGEST_TEXT} characters`,
    pieces(line) {
      const pieces: string[] = [];
      for (let begin = 0, end = 0; begin < line.length; begin = end) {
        end = pieceEnd(line, begin);
        pieces.push(line.slice(begin, end));
      }
      return pieces;
    },
    open() {
      const decoder = new TextDecoder();
      /** The beginning of a line whose end has not arrived. */
      let begun = "";
      /** What nobody has looked for the end of a line in. */
      let unread = "";
      return {
        add(bytes) { unread += decoder.decode(bytes, { stream: true }); },
        next() {
          const end = unread.indexOf("\n");
          if (end < 0) { begun += unread; unread = ""; return null; }
          const line = begun + unread.slice(0, end);
          begun = "";
          unread = unread.slice(end + 1);
          return line;
        },
        clear() { begun = unread = ""; },
        get waiting() { return begun.length + unread.length; },
      };
    },
  };
})
