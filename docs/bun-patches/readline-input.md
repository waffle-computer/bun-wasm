# node:readline and node:tty from Bun

| Source | Class | Change |
| --- | --- | --- |
| `generated/builtins/` of `node:readline`, `node:readline/promises`, `node:tty` and the internal modules that they need | Port | Bun's generated modules, unchanged except for the [lowering of the intrinsics](bun-generated-builtins.md). |
| `$toClass`, the engine's own `then` and `Promise.resolve`, `createBunTTYFunctions` and the string width in `src/js/bun_builtins.ts` | Host feature | What these modules ask of the engine and of Bun's native code. |
| `internal:abort_listener`, `internal:repl/node-shims` and `internal:util/inspect` in `src/js/bun_provided_internals.ts` | Host feature | Small internal modules over the runtime's own `events`, `util` and `fs`. |
| `src/js/terminal_streams.ts`, `src/js/live_input.ts` | Host feature | `internal:fs/streams` for `node:tty`: a read waits for the terminal while timers and servers go on. Bun reads on another thread. |
| `src/js/bun_builtin_errors.ts`, `getStringWidth` in `src/js/bun_provided_internals.ts` | Port | Bun's error messages, its validators of arguments and the width of a string. |
| `remember_terminal` and `restore_terminal` in `crates/bunwasm-process/src/lib.rs` | Port | [Who puts the terminal back](#who-puts-the-terminal-back). |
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
  stream. Here `set_raw_mode` in `crates/bunwasm-process` keeps them.
- `isatty` answers for every descriptor, so a program can open `/dev/tty` and ask there while its data comes from a pipe.

## Who puts the terminal back

`remember_terminal` and `restore_terminal` in `crates/bunwasm-process` are adapted from `bun_initialize_process` and
`bun_restore_stdio` in `src/jsc/bindings/c-bindings.cpp`. The settings are read at the start of the program and put back at
its end, so they also come back after a child that had the raw mode on and was killed.

Bun also has handlers of SIGTERM and SIGINT, in which a program that had the raw mode on puts the terminal back before it
ends. Here the parent does that, at once when it learns of the end, also if its own output is a pipe. It puts back what the
terminal had when the child began, so a parent with a raw mode of its own keeps that. Raw mode is signed: whoever turns it on
writes its process ID into two control characters that no terminal uses. So the parent knows whether its child did it, and
leaves the raw mode of a pager alone. What a child that ended by itself has changed stays, as with `stty`. After SIGKILL and
SIGHUP nobody puts anything back before the parent ends, as in Bun. A child that a worker started isn't seen to.

Bun reads and writes the settings of descriptors 0 to 2 at every start and end. Here:

- The first of the three that is a terminal is read, and only once: one system call at the start. A worker reads nothing,
  because it is a thread of its program. They are read again for a child that gets one of them from a program with a
  terminal. A child with pipes costs nothing.
- At the end nobody asks unless the program had the raw mode on or started a child. The settings are written only when they
  are different from those of the start.
- As in Bun, a program whose output doesn't go to a terminal leaves these settings alone, unless its raw mode went through
  descriptor 0, 1 or 2. Otherwise `bun x.ts | less` would break `less`. If it has opened `/dev/tty` and turned the raw mode
  on there, it puts back what was there before that.
- A program in the background never changes the terminal at its end. Bun does, and takes the raw mode from the program in
  front.
- When descriptor 0 is closed by then, 1 or 2 is used.

Two programs of a pipeline that have the raw mode on at the same time share one terminal. The first one to end can take
the raw mode from the other one, here and in Bun: both put back what was there before. After both of them the settings are
those of the start.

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
a program in six ways with the raw mode on, one of them a signal, and starts the next one directly after it. Another one
does so after a child that was killed with the raw mode on, and after two programs of a pipeline that both had it on. In
`a killed child` the parent goes on: it asks, it waits for Ctrl+C, and it writes for a pager. The session
`questions` of `tests/browser/programs/` does it with four packages from npm, and `tsx` watches a program that has the raw mode on.

[Ledger scope and pinned revisions](scope.md).
