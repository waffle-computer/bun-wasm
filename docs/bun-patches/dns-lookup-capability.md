# DNS lookup capability boundary

Class **Host feature**, original adapters. No resolver is copied.

`js/dns.ts` has `node:dns`, `node:dns/promises` and `Bun.dns`: overloads, the mask of allowed hints, literal
addresses, callbacks, `all`, and the order of results. Its public contract follows
`src/js/node/dns.ts` and `src/js/node/dns.promises.ts` of Bun at
`9510e74152073d850a18758ca41114d8f214ffa6`.

`crates/bunwasm-net/src/address.rs` answers with the C library's `getaddrinfo`, which reads
`/etc/hosts` and asks the servers of `/etc/resolv.conf`. Errors become Node's `ENOTFOUND` and the like with
`syscall: "getaddrinfo"` and the host's name.

| Paths | Class | Provenance |
| --- | --- | --- |
| `crates/bunwasm-runtime/src/js/dns.ts` | Host feature | Original facade; no copied resolver |
| `crates/bunwasm-net/src/address.rs` | Host feature | Original use of `getaddrinfo` |

`scripts/dns-lookup.test.ts` covers the facade, `crates/bunwasm-net/src/tests.rs` the lookup, and the
`dns-lookup` fixture both.

[Ledger scope and pinned revisions](scope.md).
