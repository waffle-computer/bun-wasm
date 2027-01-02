# What Bun needs from the system

Bun is an ordinary program for the Waffle kernel. `bun`, `bun-pm` and `bun-tools` are built against
Waffle's C library and import only what every other program there imports. This page says which of
those calls they use, and what a system has to have beside them. The calls themselves are described
in the kernel's own `docs/host-abi.md`.

## Imports

| Module | For |
| --- | --- |
| `wasi_snapshot_preview1` | Files, clocks, random numbers, arguments and the environment |
| `runtime_fs` | Modes, locks, the working directory, `access`, and `inotify` |
| `runtime_proc` | Processes, pipes, signals, `signalfd` and terminals |
| `runtime_net` | Sockets |

None of them is optional, and there is nothing for Bun alone. Rust code calls `libc::poll`,
`libc::socket` and the rest, and the C library does the import. Only `inotify` is imported directly,
because the C library has no header for it (`crates/bunwasm-runtime/src/watch_natives.rs`).

## Files

| Path | What |
| --- | --- |
| `/usr/bin/bun` | The program. `bunx`, `node` and `nodejs` are links to it, and it looks at the name it was started with |
| `/usr/lib/bun/bun-pm` | The package manager. `bun` becomes this program for `bun install`, `bun add` and the like |
| `/usr/lib/bun/bun-tools` | `bun lint`, `bun fmt` and `bun check`, in the same way |
| `/bin/bash`, `/bin/sh` | Package scripts, `Bun.$` and `bun exec` look for `bash` and then `sh` on `PATH`, falling back to `/bin/sh` |
| `/run/bun/fetch.sock` | The page answers requests to other computers there ([Network](network.md)) |
| `/proc/self/exe` | Says where the running program is, for `process.execPath` |
| `/etc/hosts`, `/etc/resolv.conf` | The C library reads them when it looks up a name |
| `/dev/null`, `/tmp` | As everywhere |

`installBun()` in `src/install-bun.ts` makes those that are Bun's own.

## Processes

`crates/bunwasm-process` starts, waits for and signals children, for the runtime and for the package
manager. It runs natively in its unit tests, and `tests/kernel/run.sh` runs the same tests on the
kernel.

- **Start:** `posix_spawnp` with the environment's own PATH. A program that is missing or can't run
  is an error of the call, so `Bun.spawn` throws and no child is left behind. `detached: true` gives
  the child a session of its own. Ignored stdio is `/dev/null`.
- **Pipes:** no child gets a pipe that wasn't meant for it, because every one is made with
  `O_CLOEXEC`. This process's end never waits.
- **Signals:** those with a JavaScript handler, and SIGCHLD, are blocked and read from a `signalfd`.
  All others have the default action, also while JavaScript computes. SIGPIPE is ignored. SIGKILL
  and SIGSTOP can't have a handler (`EINVAL`).
- **Worker threads:** a `Worker` is a child process with two more pipes for its messages.

The runtime's JavaScript gets this as natives:

| Native | Answers |
| --- | --- |
| `processIdentity()` | `[pid, ppid]` |
| `userIdentity()` | `[uid, gid]`, which never change |
| `kernelVersion()` | `[release, version]` of `uname` |
| `umask(mask?)` | Sets the mask of the process, or only reads it; answers the one before |
| `procCanRun(path)` | Whether it is a file that this process may run |
| `procSpawn(file, search, argv, env, cwd, descriptors, detached)` | A process number. `search` is a PATH or `undefined`. `descriptors[n]` is what the child has as `n`, with `null` for `/dev/null` |
| `procPipe(keep)`, `procAdopt(fd)`, `procClose(fd)` | Descriptors |
| `procRead(fd, room)`, `procWrite(fd, bytes)` | Bytes, and how many were taken |
| `procWait(pid)` | How it ended, once |
| `procKill(pid, signal)` | 0. A negative `pid` is a process group |
| `procPoll(subscriptions, timeout)` | Whether something is ready |
| `signalDisposition(signal, disposition)`, `nextSignal()` | Handlers, and the next signal for one |
| `terminalSetRawMode(fd, raw)` | 0 |
| `terminalSize(fd)` | `[columns, rows]` |

Where a number is the answer, one below zero is a negated error number of the C library.

## Waiting

There is one wait for everything. Whatever has to wait puts a waiter with a `step()` and
`subscriptions()` into the event loop. A subscription is a record of two words: its kind (readable 0,
writable 1, the end of a child 2) and a descriptor or a process. `poll.ts` makes them.

The browser runs scripts on the Worker's own event
loop. It asks `procPoll` without waiting, and the kernel then changes a word of shared memory when
  one of those descriptors does. `web/src/news-listener.ts` waits for that word with
  `Atomics.waitAsync`.

## The adapter for the browser's engine

The kernel loads `web/src/program-adapter.ts` beside `bun-browser.wasm`, before the program starts,
and gives it the word of shared memory. The adapter has no imports for the program.

`_start` prepares a script and returns. If `bunwasm_ready()` is then 1, `engine-host.js` runs it on the
Worker's engine, and the program ends when the event loop has nothing left to do. For commands
without a script it is 0, and the program ends at once. All other exports with that prefix are the
bridge between both sides ([Browser engine](engine-browser.md)).

A script runs in the realm of its Worker, but the kernel leaves only the language, streams and a few
harmless globals there. `fetch`, `WebSocket`, `Request` and the others are Bun's own.

The adapter also has a port to the page, as `lane.port`. Only the objects that workers share go over it
([Shared memory](worker-threads.md#shared-memory)). Everything else goes through system calls.

## File watches

`fs.watch` is one `inotify` descriptor for each program, which the event loop watches like any other.
A recursive watch is one watch of the kernel (`IN_RECURSIVE`). When a program reads so slowly that the
kernel drops events, each of its watchers ends with the error `EOVERFLOW`.
