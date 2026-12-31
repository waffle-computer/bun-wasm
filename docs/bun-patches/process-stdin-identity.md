# Process stdin and Waffle identity

Class **Host feature**. `process_stdin.ts` is an original adapter. No Bun or Node
implementation was copied. It delegates Node stream behavior to the existing
`node:stream` builtin. Reference APIs are `process.stdin` and `stream.Readable`
in Node v26.12.1 and Bun v1.4.4.

The reader requests one chunk of at most 65,536 bytes per readiness step. An
EAGAIN result keeps the waiter subscribed to fd 0. A successful read completes
that waiter; Readable requests another read only when it has demand or buffer
space. This lets timers run between chunks and bounds default buffering to the
Readable high water mark. Node's builtin handles pause/resume, encoding across
chunks, readable events, EOF and async iteration.

Who may read is as in Bun's `getStdinStream` (`src/js/builtins/ProcessObjectInternals.ts` at
`a7733435cf40429e3b35c36072769df2052b80f1`), whose rules are adapted here. The stream owns the descriptor from
`resume`, a `readable` listener, `ref` or a `read` that takes something. A tick after `pause`, unless it flows again,
it gives it up: the waiter goes, and nothing is taken from the descriptor until something owns it again. A child with
the same input or the shell then gets what is typed next. A read that the stream asked for meanwhile starts at that
time. `ref` after `pause` owns the descriptor and so keeps the program alive, as in Bun; Node ends there.

On a terminal the stream has the prototype of [`tty.ReadStream`](readline-input.md).

`ref` and `unref` update the current waiter's loop reference. Destroy removes
that reference immediately, prevents any further read and closes only fd 0. A canceled
waiter retires at the next I/O pump without reading or subscribing again. The unrelated synchronous
`readStdin` data native remains for explicit whole-file APIs and CLI input.

The lifetime control also uses the generated guest stream bundle and actual
net I/O waiter core to check pause, resume and explicit ref/unref.
These controls are not compiled-guest acceptance.

The source factory controls use the real host Readable implementation with a
scripted descriptor boundary. They do not prove compiled-guest scheduling.
`tests/fixtures/process-stdin` checks real parent/child event and iterator
protocols before EOF, including a timer while the pipe remains open. Its native
manifest enrolls the fixture in all existing guest-engine gates; a source test
or native Bun control is not a substitute for those gates.

Each pending read captures the async-context frame current when it starts
([resource frames](0008-await-context-hooks.md)); its data and end run in that frame, as native Bun 1.4.4
reports (Node reports the frame `process.stdin` was first read in). A read requested while one is pending
joins it, so a later `read(0)` does not move it. Finishing a read and destroy
release its frame in a `finally`; a destroyed stream's retained waiter holds none.

| Patch or source | Class | Change |
| --- | --- | --- |
| `process_stdin.ts`, process reader delegation and declarations | Host feature | Original nonblocking Node stdin adapter over Waffle descriptors. |
| Source controls and `process-stdin` fixture | Host feature | Original bounded flow, cancellation and cross-process protocol checks. |

[Ledger scope and pinned revisions](scope.md).

## Logical process identity

`process.pid` and `process.ppid` are what `getpid` and `getppid` answer, and `ppid` asks at each read, as in
Bun: when the parent ends, another program takes its place. A worker thread is a child process and shows the
pair that its creator had when it started it.
