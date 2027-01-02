## Lint process environment

Class **Host feature**, original adapters: `crates/bunwasm-tools/src/lint_command.rs` and
`configuration_process.rs`.

`bun lint` evaluates JavaScript configurations with Bun's own programs for it. Each one runs in a child
process, `/usr/bin/bun` with the caller's working directory and a filtered environment, because
`bun-tools` has no JavaScript engine. Pinned Bun does the same with `--no-orphans`
(`src/runtime/cli/lint_command.rs::run_and_exit`).

Pinned Bun has no limits here. The adapter ends a child after five seconds or eight MiB of output, reaps it
and reports the refusal like any other error in a configuration. A start error keeps its code.

`src/js/bun_plugin.ts` implements synchronous runtime `Bun.plugin` setup and the
`build.module(name, factory)` loader that those programs use. ESM and CommonJS share the exports
object, which is made at first use. Other hooks of runtime plugins and asynchronous setup are not
implemented.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [Lint process environment](#lint-process-environment) | Host feature | Original child process with limits for each evaluation, and object modules of runtime plugins |

[Ledger scope and pinned revisions](scope.md).
