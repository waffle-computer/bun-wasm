# Guest TLS registry lifecycle

Classification: original adapter.

`crates/bunwasm-runtime/src/lib.rs`, `src/natives.rs`,
`src/js/bootstrap.js`, and `src/tls/` connect the existing six-operation TLS
driver to one process-owned registry. The adapter uses the existing typed
native dispatcher and adds the private `tlsDispose()` operation.

The process state snapshots the guest `NODE_EXTRA_CA_CERTS` value and a bounded
prefix of the guest file before application code runs. It passes `Absent`,
`Bytes`, or `Unavailable` into the registry. The registry
never rereads the path after startup.

Disposal is once-only and terminal. It drops connections before contexts,
releases lazy bundled roots and pending startup bytes, and makes retained
native closures reject new context or connection allocation. Repeated disposal
is harmless. Typed release remains idempotent for stale IDs. The bootstrap exit
finalizer calls `native.tlsDispose()` after I/O cancellation and before worker
exit. The Worker also disposes the registry in `EngineHost.exit`.

The direct native tests in `src/tls/tests.rs` cover bounded startup snapshots,
absent versus unavailable files, typed registration, idempotent disposal, and
terminal allocation rejection.
