## Key derivation and small names of node:crypto

Upstream: Bun `src/runtime/node/node_crypto_binding.rs`, `src/js/node/crypto.ts` and `src/jsc/bindings/ProcessBindingConstants.cpp`, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

`node_kdf.ts` checks the arguments of `scrypt`, `scryptSync`, `argon2` and `argon2Sync` as Bun does, and `node_kdf.rs` derives: scrypt with
BoringSSL and argon2 with the crate that `Bun.password` uses. `crypto_extras.ts` has `getFips`, `setFips`, `setEngine`, `secureHeapUsed`
and the like, which Bun answers for a BoringSSL without them. `node_constants.ts` has the constants of `node:crypto`, `node:os`,
`node:async_hooks` and `node:constants`, as Bun reads them from Linux headers.

`tests/fixtures/node-constant-values` compares every value with Linux.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/node_kdf.rs`, `crates/bunwasm-runtime/src/js/node_kdf.ts`](#key-derivation-and-small-names-of-nodecrypto) | Port | Bun's derivations and their checks. |
| [`crates/bunwasm-runtime/src/js/crypto_extras.ts`, `crates/bunwasm-runtime/src/js/node_constants.ts`](#key-derivation-and-small-names-of-nodecrypto) | Port | Bun's answers and values. |

[Ledger scope and pinned revisions](scope.md).
