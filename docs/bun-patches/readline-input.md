# node:readline and node:tty from Bun

| Source | Class | Change |
| --- | --- | --- |
| `generated/builtins/` of `node:readline`, `node:readline/promises`, `node:tty` and the internal modules that they need | Port | Bun's generated modules, unchanged except for the [lowering of the intrinsics](bun-generated-builtins.md). |
| `$toClass`, the engine's own `then` and `Promise.resolve`, `createBunTTYFunctions` and the string width in `src/js/bun_builtins.ts` | Host feature | What these modules ask of the engine and of Bun's native code. |
| `internal:abort_listener`, `internal:repl/node-shims` and `internal:util/inspect` in `src/js/bun_provided_internals.ts` | Host feature | Small internal modules over the runtime's own `events`, `util` and `fs`. |
| `src/js/terminal_streams.ts`, `src/js/live_input.ts` | Host feature | `internal:fs/streams` for `node:tty`: a read waits for the terminal while timers and servers go on. Bun reads on another thread. |
| `src/js/bun_builtin_errors.ts`, `getStringWidth` in `src/js/bun_provided_internals.ts` | Port | Bun's error messages, its validators of arguments and the width of a string. |
| `FileHandle.readLines` in `src/js/fs_file_handle.ts` | Port | Bun's method in `src/js/node/fs.promises.ts`. |

Upstream revision: Bun `a7733435cf40429e3b35c36072769df2052b80f1`. The modules are `src/js/node/readline.js`,
`src/js/node/readline.promises.js` and `src/js/node/tty.ts`, and of `src/js/internal/`: `readline/*.js`,
`async_context_frame.ts`, `primordials.js`, `shared.ts`, `tty.ts`, `repl/history.js`, `repl/node-errors.js`,
`repl/node-inspect.js` and `repl/node-primordials.js`.

Before, `node:readline` was an adapter of our own. It split what came into lines, and had no line editor: no
`emitKeypressEvents`, no history, no `Interface` class, no `readline/promises`, and cursor functions that did
nothing. Programs that ask questions, such as `create-vite`, stopped at the first one. `node:tty` had only
`isatty`. Both are Bun's own now, and the adapter is gone.

## What the modules need

- Bun's code reaches `then` and `Promise.resolve` by JavaScriptCore's private names. No other engine has those, so
  the loader takes the engine's two functions before the program runs. A program can replace `Promise.prototype.then`
  or `Promise.resolve` and readline still works. `node:stream` takes `Promise.resolve` from there as well.
- `$toClass` is `jsFunctionToClass` of `ZigGlobalObject.cpp`: it gives a function the prototype chain and the name
  that a class has.
- `createBunTTYFunctions` has `isatty`, the size and the raw mode. Bun keeps the settings of the terminal in each
  stream. Here `set_raw_mode` in `crates/bunwasm-process` keeps them, as before. Whatever way the program ends, they are
  put back while its descriptors still work, through standard input, output or error if the first one is closed.
- `isatty` answers for every descriptor, so a program can open `/dev/tty` and ask there while its data comes from a pipe.

`process.stdin` of a terminal has the prototype of `tty.ReadStream`, because programs ask with `instanceof` before
they turn on the raw mode.

`process.stdout` and `process.stderr` are still the runtime's own writers, which write at once. They answer as Bun's:

- `getColorDepth` and `hasColors` are Bun's functions and look at `TERM`, `COLORTERM`, `NO_COLOR` and the others.
- `instanceof tty.WriteStream` and `instanceof fs.WriteStream` are true. In Bun the two classes have one prototype, so
  that is so for a pipe as well. The writers get it when `node:tty` loads.
- The methods of a terminal and `isTTY` are there only on a terminal.

- `Object.defineProperty(f, "prototype", { get() … })` is possible only for JavaScriptCore's builtin functions. The
  generator makes it `definePrototypeGetter`, which runs the getter at once; the getter sets the value itself.
- `src/js/bun_builtin_errors.ts` has the messages of Bun's `$ERR_…` errors and the validators that readline uses.
  It is ported from `src/jsc/bindings/ErrorCode.cpp` and `NodeValidator.cpp`. As there, the
  text of an error has its code: `TypeError [ERR_INVALID_ARG_TYPE]: …`.
- `getStringWidth` counts each code point, as Bun's `src/js/internal/util/inspect.js` does. `Bun.stringWidth` counts
  an emoji of several code points once.

## Input that several readers share

A paused `process.stdin` takes nothing from the descriptor, as in Bun: a child or the shell reads it next. See
[process stdin](process-stdin-identity.md).

## Tests

The fixtures `node-readline-keys`, `node-readline-lines`, `node-readline-terminal`, `node-readline-promises`,
`node-tty`, `readline-own-promise`, `stdio-writers` and `file-handle-read-lines`, and the case `stdin-paused`, print the
same with Bun 1.4.5 on Linux.
`tests/browser/terminal/` types at a terminal and compares the whole screen with Linux: keys, editing, pasted text,
history, Ctrl+C, Ctrl+D, another size, a child that reads the same terminal, and the shell afterwards. One session ends
a program in six ways with the raw mode on, one of them a signal, and starts the next one directly after it. The session
`questions` of `tests/browser/programs/` does it with four packages from npm.

[Ledger scope and pinned revisions](scope.md).
