## Certificates and names of node:tls

Upstream: Bun `src/js/node/tls.ts`, `src/js/internal/tls.ts` and `src/jsc/bindings/NodeTLS.cpp`, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

`tls_certificates.ts` has `rootCertificates`, `getCACertificates`, `setDefaultCACertificates`, `getCiphers`,
`convertALPNProtocols` and `parseCertString`. The roots are those that the TLS code of the guest trusts: the native
`tlsRoots` hands them out in DER.

Local changes: `getCACertificates("system")` is empty, because a page doesn't show the browser's store. A server of
TLS stays unsupported, and the methods of a socket that would show BoringSSL's connection say that they don't exist.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/tls_certificates.ts`](#certificates-and-names-of-nodetls) | Port | Bun's lists and helpers over the bundled roots. |
| [`crates/bunwasm-runtime/src/tls/bindings.rs`](#certificates-and-names-of-nodetls) | Host feature | The native that gives the bundled roots. |

[Ledger scope and pinned revisions](scope.md).
