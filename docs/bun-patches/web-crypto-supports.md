## SubtleCrypto.supports

Upstream: WebKit `Source/WebCore/crypto/SubtleCrypto.cpp` and `CryptoAlgorithmRegistry`, in the revision that Bun `a7733435cf40429e3b35c36072769df2052b80f1` pins.

`subtle_supports.ts` answers whether an operation takes an algorithm with these parameters. It names what this runtime's
`SubtleCrypto` has. `tests/fixtures/webcrypto-supports` runs the same on Linux.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/subtle_supports.ts`](#subtlecryptosupports) | Port | WebKit's check of names and parameters in TypeScript. |

[Ledger scope and pinned revisions](scope.md).
