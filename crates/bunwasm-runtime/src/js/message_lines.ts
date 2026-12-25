// The messages of a channel to another program, one line each, whose text arrives in pieces. Each
// character is looked at once, however many pieces a line takes.
(function (): BunWasm.MessageLines {
  "use strict";
  return {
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
