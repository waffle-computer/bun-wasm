## Blocking Web guest checks

Original bun-wasm CI and test tooling. No upstream implementation is copied or
adapted here. The seven existing artifact-backed Web cases move out of the
fixture-free test glob without changing their assertions, fixtures or timeouts.
The shared compose helper keeps the existing executable, lint and install checks.

`scripts/test-web-guests.ts` verifies the existing guest build receipts and shared
patched Bun/sysroot identity before running a selected group. No job in CI runs
them, see [Web guest tests](../ci-web-guests.md).

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| Web guest CI, receipt preparation, selector and source probes | Host feature | Original adapters and workflow wiring; moved bun-wasm tests, no new upstream source. |

[Ledger scope and pinned revisions](scope.md).
