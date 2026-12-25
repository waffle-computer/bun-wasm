## Foreign lockfile migration

Class **Host feature**. The code is Bun's own `src/install/migration/`. Its only local change is in
[0033](0033-wasi-security-integrity-frozen-and-tag-substitutions.md): passwords in addresses are removed or refused, and
broken hashes are refused. The adapters that stood here before are gone. See
[Foreign lockfile migration](../lockfile-migration.md) for the behavior and its tests.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [Foreign lockfile migration](#foreign-lockfile-migration) | Host feature | Bun's migration without passwords and broken hashes. |

[Ledger scope and pinned revisions](scope.md).
