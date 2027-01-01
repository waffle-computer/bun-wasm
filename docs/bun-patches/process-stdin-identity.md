# Standard input and Waffle identity

Everything that reads standard input reads one stream, as in Bun: `process.stdin`, `node:readline`, `Bun.stdin` and its
streams, and `for await (const line of console)`. The lock of that stream says who reads. A second reader gets
`ERR_INVALID_STATE`. `alert`, `confirm` and `prompt` read the descriptor themselves and the program waits, also as in
Bun ([prompts](web-prompts.md)).

| Source | Class | Change |
| --- | --- | --- |
| `crates/bunwasm-runtime/src/js/process_stdin.ts` | Port | `getStdinStream` of Bun's `src/js/builtins/ProcessObjectInternals.ts`: when the stream takes the input, when it gives it up, `ref`, `unref`, and what `end` and `close` do. |
| `crates/bunwasm-runtime/src/js/input_source.ts` | Host feature | The stream behind `Bun.stdin.stream()`. Bun has it in native code (`FileReader`), which reads on another thread. |
| `crates/bunwasm-runtime/src/js/live_input.ts` | Host feature | One read of a descriptor that waits while timers and servers go on. |
| `show_before_read` in `crates/bunwasm-runtime/src/lib.rs` | Host feature | Output of `console.log` is held for the end of the turn. A read that stops the program, such as `fs.readSync(0)`, shows it first. |

Upstream revision: Bun `a7733435cf40429e3b35c36072769df2052b80f1`.

## The rules

- `process.stdin` takes the stream at `resume`, a `readable` listener, `ref`, or a `read` that asks for something. `ref`
  counts also before the first read.
- A tick after `pause` it gives the stream up, unless it flows again. The read that waits is taken back and no byte is
  lost: a child with the same input, the shell, or another reader gets what comes next.
- The input keeps the program alive while somebody holds the stream, unless `unref` was the last word.
- While somebody holds the stream, up to 64 KiB are read ahead. So the end of a pipe is found without a read, as in Bun.
- `destroy` ends the stream and leaves descriptor 0 open. No stream of `node:fs` closes descriptor 0 either.
- A redirected file is read by position, from its start, wherever its cursor is. The cursor stays where it was.
- `ref` and `unref` exist for a terminal, a pipe and a socket, `setRawMode` for a terminal. On a file there are none.
- Bun opens `/dev/null` at its start in place of a closed descriptor 0. A closed standard input is empty here too.
- On a terminal the stream is a [`tty.ReadStream`](readline-input.md), otherwise an `fs.ReadStream`.
- A read keeps the async context in which it started ([resource frames](0008-await-context-hooks.md)). Its data and the
  end run there.

One difference is on purpose. When `process.stdin` was paused, a later reader of `Bun.stdin` never gets data in Bun
1.4.5. Here it gets what comes.

## Tests

The fixtures `stdin-owner`, `process-stdin` and `readline-own-promise` and the cases `stdin-paused` and `stdin-closed`
print the same with Bun 1.4.5 on Linux. `scripts/process-stdin.test.ts` runs the modules with a scripted descriptor: demand,
pause, `ref` and `unref`, a second reader, and what is left after `destroy`.

## Logical process identity

`process.pid` and `process.ppid` are what `getpid` and `getppid` answer, and `ppid` asks at each read, as in
Bun: when the parent ends, another program takes its place. A worker thread is a child process and shows the
pair that its creator had when it started it.

[Ledger scope and pinned revisions](scope.md).
