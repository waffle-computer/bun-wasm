# bun repl and node:repl

| Local source | Classification | Upstream source |
| --- | --- | --- |
| `crates/bunwasm-runtime/src/js/node_repl.ts` evaluation: Bun's transpiler in `replMode`, `{ value }` unwrapping, awaiting async results, `_` and `_error`, dot commands | Adapted upstream implementation | Bun `src/runtime/cli/repl.rs` (`evaluate_and_print`, `ReplCommand::ALL`) at `9510e74152073d850a18758ca41114d8f214ffa6`, SHA-256 `e021483fb134269cd678eb21e828f4a6fd2413b219beb9b51124354b5a29fc43` |
| `node_repl.ts` line editor, module lookup, error formatting, `REPLServer`/`start()` surface, piped-input mode | Original adapter | None |
| `crates/bunwasm-cli/src/main.rs` `bun repl` banner and lifetime | Adapted upstream text | Bun `repl.rs` banner |
| `crates/bunwasm-runtime/src/js/bun_builtins.ts` and `crates/bunwasm-process/src/lib.rs` | Original adapter | Waffle terminal attributes through `tcsetattr` |

`node:repl` provides `start()` and `REPLServer` (with `defineCommand`, `displayPrompt`, `clearBufferedCommand`, `close` and the `exit` event) on top of the same evaluation as native `bun repl`: input goes through `Bun.Transpiler({ loader: "tsx", replMode: true })`, so declarations persist, TypeScript works and top-level `await` resolves before printing. Unterminated input continues on a `...` line: Bun's "end of file" errors, plus an open template literal, block comment or bracket; an unterminated `'...'` or `"..."` is an error. Ctrl+C during a pending `await` stops waiting and returns to the prompt, and nothing queued after `.exit` runs. Dot commands are `.help`, `.exit`, `.clear`, `.break`, `.history`, `.load` and `.save`; `.copy` and `.editor` are left out.

The global evaluation context uses the module loader's `require` with a filename in the REPL's initial working directory. A caller's existing binding takes precedence. When the JavaScript engine supplies only stack frames, the printer includes the error name and message above them.

The browser terminal leaves echo to the program, so the original editor echoes and redraws its line and handles history, cursor keys, Ctrl+A/E/U/K/L, Ctrl+C (clear, then exit on a second press) and Ctrl+D. When standard input is not a terminal, lines are evaluated in order with no banner or prompts, and the REPL exits at end of input.

`process.stdin.setRawMode` puts the terminal in raw mode while the REPL runs and restores its settings on exit.
`scripts/node-repl.test.ts` checks piped input, continuation rules, Ctrl+C cancellation, `.exit`, raw mode and line editing.
The `bun repl` case in `tests/browser/playground/terminal-cases.ts` starts the REPL in Bash, types expressions,
interrupts a line and checks that Bash reads a full line after the REPL exits.
