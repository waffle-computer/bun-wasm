# 006. Bun is an ordinary program of the Waffle kernel

Status: accepted
Date: 2026-12-24
Replaces: 002, 003

## Context

Bun used to get its network from functions that its host put into the function table, its child
processes from calls that carried JavaScript objects, and its file watches from a protocol of its
own. A page, the native launcher and the test host in Node each had to provide all of that, and
none of it worked for another program. The Waffle kernel now has processes, pipes, signals,
`signalfd`, sockets, `inotify` and `poll` for every program, and a C library that calls them.

## Decision

Bun is built against that C library and imports only what every other program imports. Its Rust code
calls `posix_spawn`, `poll`, `socket` and the rest like a program on Linux does. There is one wait for
everything, and the event loop of each engine is built on it.

Two things stay outside, because the kernel can't have them: the browser's `fetch`, which the page
answers on a Unix socket, and the JavaScript that runs scripts on the Worker's own engine.

## Alternatives considered

- **Keep the calls in the host and let the kernel provide them.** Every call would have two owners, and
  a program next to Bun would still see other processes and sockets than Bun does.
- **Let the page fetch for the program through the adapter.** It is faster for one program, but
  `bun install` has no adapter, and the other engines have none either.
- **Start Bun's own code from the page, without a file.** Then a shell can't start it, and nor can Bun.

## Consequences

A plain WASI host can't run Bun. Tests run on the kernel, in a browser. The crates for processes and
the network have no knowledge of the browser and are tested natively too.

Whatever the kernel lacks is added there, for all programs.
