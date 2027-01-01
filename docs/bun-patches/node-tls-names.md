## Certificates and names of node:tls

Upstream: Bun `src/js/node/tls.ts`, `src/js/internal/tls.ts` and `src/jsc/bindings/NodeTLS.cpp`, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

`tls_certificates.ts` has `rootCertificates`, `getCACertificates`, `setDefaultCACertificates`, `getCiphers`,
`convertALPNProtocols` and `parseCertString`. The roots are those that the TLS code of the guest trusts: the native
`tlsRoots` hands them out in DER.

`getCACertificates("system")` reads the files that Bun reads (`src/runtime/socket/system_certs.rs`), in the file system
of the program. A page has none of them unless one is put there, and the browser's own store is hidden from it.

`rootCertificates` is one of the names that an ES import reads only when the program does (`internal.lateExports`), so an
import of another name from `node:tls` doesn't write all roots as PEM.

Local changes: a certificate that OpenSSL can't read is left out and the rest of its file is still read. A server of
TLS stays unsupported, and the methods of a socket that would show BoringSSL's connection say that they don't exist.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/tls_certificates.ts`](#certificates-and-names-of-nodetls) | Port | Bun's lists and helpers over the bundled roots. |
| [`crates/bunwasm-runtime/src/tls/bindings.rs`](#certificates-and-names-of-nodetls) | Host feature | The native that gives the bundled roots. |

[Ledger scope and pinned revisions](scope.md).
