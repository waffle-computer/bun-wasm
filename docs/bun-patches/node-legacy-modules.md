## Underscored modules of Node

Upstream: Bun `src/js/node/_http_*.ts`, `_stream_*.ts` and `_tls_*.ts`, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

`node_legacy.ts` gives `_http_agent`, `_http_client`, `_http_common`, `_http_incoming`, `_http_outgoing`, `_http_server`, `_stream_*` and `_tls_*` as views of the
public modules, where Bun's files are. `HTTPParser` and the fields that only Bun's server reads are missing, which
`tests/fixtures/builtin-names/exceptions.json` lists.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/node_legacy.ts`](#underscored-modules-of-node) | Host feature | Views of the public modules under Node's old names. |

[Ledger scope and pinned revisions](scope.md).
