# Watched runs

Class **Host feature**, **original adapter**. No Bun implementation is copied. The behavior reference is Bun 1.4.5's `--watch` on Linux, as its program and `src/jsc/hot_reloader.rs`, `src/watcher/` and `reload_process` in `src/bun_core/util.rs` show it. What a user sees, and where it differs from Bun, is in [Watched runs](../watch-run.md).

Bun's own watcher cannot run here as it is: it is a second thread that calls `execve` while the program may be computing, and the guest has one thread. So the event loop asks for changes instead, and the restart is an `exec` of the kernel by the process itself. No second process supervises the first.

`watch_run.rs` owns the inotify descriptor, the names of the loaded files and the options of the command line. The module loader reports a file before it reads it. `watch_run.ts` owns the order of a restart: settle, listeners, screen, workers, `exec`. The process goes on, so it waits for the end of its workers, which would stay as zombies otherwise. `exec_afresh` in `bunwasm-process` closes the descriptors and puts the terminal and the signal mask back, as Bun does before its own `execve`. `engine-host.js` keeps a finished program waiting. After the `exec` it lets the kernel's own error through, so that nothing of the old program runs any more and the page can end its Worker at once.

The command line is read in `crates/bunwasm-cli/src/main.rs`. Which options take the next argument as their value comes from the tables of `src/runtime/cli/Arguments.rs`, copied into `tool_args.rs`, so `--watch` as such a value or after `--` is not the option. As in Bun, the options that follow `-e CODE` are Bun's own up to the first argument that isn't one. A worker made from code therefore gets its arguments after a `--`.

Nothing of this is loaded without `--watch`. The fixtures `cli-watch-run`, `cli-watch-options`, `cli-watch-missing`, `cli-watch-errors`, `cli-watch-signals` and `cli-watch-children` have the output of Bun 1.4.5 as their expectation. `cli-watch-busy` holds what differs from Bun.
