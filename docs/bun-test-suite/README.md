# Bun upstream test-suite records

These results are from October 2026, before Bun was a program of the kernel: upstream's suite at `cd95fa7a13b3` with QuickJS and JavaScriptCore inside Wasm on the native launcher, and with the browser's engine in Node. The tools that made them are gone, and nothing runs the suite at the moment. `dependencies/` stays, because `scripts/generate-ws.sh` takes the package `ws` from it.

- [results.md](results.md): measured scope, provenance, per-directory tables, commands, and limits. Start here.
- [triage.md](triage.md) and [failures.tsv](failures.tsv): first blocker of every failing file.
- [investigations.md](investigations.md): regressions, timeout controls, and ranked next fixes.
- `*.json`, `*.tsv`, `*-files.txt`: raw snapshots and fixed file selections the scripts read.

Paths such as `/work/reports/...` in these files are the recording machine's, not yours.
