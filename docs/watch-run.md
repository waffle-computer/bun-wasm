# Watched runs

`bun --watch src/index.ts` runs a program and starts it again when a file changes that it has loaded. `bun --watch run`, `bun run --watch` and a package script with such a command do the same. So do `bun test --watch` and `bun --watch -e CODE`.

A restart is a new program in the same process, as in Bun on Linux. The process ID, the arguments, the flags, the environment that the process began with and the standard streams stay. Everything else goes: globals, timers, workers and open files and sockets. A server can therefore take its port again at once, and a page in the preview reaches the new one. Children that the program has started stay alive, and so does the channel to a parent that used `fork()`.

The program also starts again after it has ended or failed. When nothing is left to do, `beforeExit` comes and the process waits. An error is printed, timers stop, and a server that is already up goes on. `process.exit()` ends the process.

## Which files

Every module that the program has loaded is watched: its entry, static and dynamic imports, `require()`, imported data and preloads. Installed packages in `node_modules`, files that are only read, and the scripts of workers are not.

A folder is watched before a file in it is read, so a change is never missed, also not while the program starts. A few writes that follow each other within 20 ms make one restart.

If an import finds nothing, the program also starts again as soon as the module is there. For that the project of the importing file is watched. The project is the topmost folder above it with a `package.json`.

## Before a restart

- Listeners for `SIGTERM` run, and nothing after them: no `exit` event, no timers. `--watch-kill-signal SIGUSR2` chooses another signal.
- The screen is cleared if the output has colours. `--no-clear-screen` or `BUN_CONFIG_NO_CLEAR_TERMINAL_ON_RELOAD=1` keeps it.

Ctrl+C ends the process with status 0, unless the program listens for `SIGINT`.

## Differences from Bun

- Bun watches in a second thread and also restarts a program in the middle of a long computation. Here the program has one thread, so it restarts when it returns to its event loop. One that never does has to be ended: Ctrl+C does that, with status 130 and not 0.
- Bun doesn't notice that a missing module has appeared. It waits for a change of a file that it knows.
- After `process.chdir()`, Bun looks for a relative entry in the new folder and ends. Here it is found.
- If a `SIGTERM` listener throws, Bun prints the error and never restarts. Here it restarts.
- `bun --watch -p CODE` prints the value. Bun prints nothing.
- `bun build --watch` is not available.
