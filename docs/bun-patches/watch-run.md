# Watched runs

Class **Host feature**, **original adapter**. No Bun implementation is copied. The behavior reference is Bun 1.4.5's `--watch` on Linux, as its program and `src/jsc/hot_reloader.rs`, `src/watcher/` and `reload_process` in `src/bun_core/util.rs` show it. What a user sees, and where it differs from Bun, is in [Watched runs](../watch-run.md).

Bun's own watcher cannot run here as it is: it is a second thread that calls `execve` while the program may be computing, and the guest has one thread. So the event loop asks for changes instead, and the restart is an `exec` of the kernel by the process itself. No second process supervises the first.

`watch_run.rs` owns the inotify descriptor, the names of the loaded files and the search for a module that was missing. The module loader reports a file before it reads it. `watch_run.ts` owns the order of a restart: settle, listeners, screen, workers, `exec`. `exec_afresh` in `bunwasm-process` closes the descriptors and puts the terminal and the signal mask back, as Bun does before its own `execve`. `engine-host.js` keeps a finished program waiting. After the `exec` it lets the kernel's own error through, so that nothing of the old program runs any more and the page can end its Worker at once.

Nothing of this is loaded without `--watch`. The fixtures `cli-watch-run`, `cli-watch-errors` and `cli-watch-signals` have the output of Bun 1.4.5 as their expectation. `cli-watch-missing` and `cli-watch-busy` hold what differs from Bun.
