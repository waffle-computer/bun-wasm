## The size of a terminal

Class **Adapted implementation**. `followSize` in `crates/bunwasm-runtime/src/js/process.ts`, `terminal_size` in
`crates/bunwasm-process/src/lib.rs`.

- **Upstream:** Bun `f11d283c`, `WriteStream` in `src/js/node/tty.ts`, `getStdioWriteStream` in
  `src/js/builtins/ProcessObjectInternals.ts` and `getWindowSize` in `src/jsc/bindings/ProcessBindingTTYWrap.cpp`.
- **Same as upstream:** `columns` and `rows` come from `TIOCGWINSZ` when the stream is first used, never from `COLUMNS` or
  `LINES`. A listener of `SIGWINCH` calls `_refreshSize`, and `resize` follows when the size is another one. A stream that is no
  terminal has no size.
- **Changed:** our writers of `stdout` and `stderr` are no `tty.WriteStream`, so they get these members one by one.
- **Why it exists:** the size was always 80 by 24, and a program that draws the whole terminal wrote past its edge.

`scripts/stdio-cursor.test.ts` has the rules, and the playground's case "tells a program how big its terminal is" the terminal
of a page.
