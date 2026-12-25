# App matrix records

These results are from October and November 2026, before Bun was a program of the kernel: Bun with QuickJS and JavaScriptCore inside Wasm on the native launcher, and with the browser's engine in Node and Chromium. The tools that made them are gone, and with them every command below. The projects that count now are the cases of [`tests/browser/sandbox/`](../../tests/browser/sandbox/cases.ts).

- [compatibility.md](compatibility.md): the full run log, in order, with reproduction commands. Read the generated "Current full replay" section for the latest result and treat earlier sections as history.
- `measurements/2026-10-17/*.json`: the raw snapshots the generated tables read.
- Per-package notes: [esbuild](esbuild-results.md), [Rollup](rollup-results.md), [framework exits](exit-provenance.md), [server in the browser](server-browser.md), [classifications](classifications.md).

Paths such as `/work/reports/...` in these files are the recording machine's, not yours.
