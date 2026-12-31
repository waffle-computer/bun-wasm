# DNS lookup capability boundary

Class **Host feature**, original adapters. No resolver is copied.

`node:dns` and `node:dns/promises` are Bun's own `src/js/node/dns.ts` and `dns.promises.ts` at
`a7733435cf40429e3b35c36072769df2052b80f1`, through the [builtin loader](builtin-loader-adapter.md). `js/dns.ts` is
what they ask: `Bun.dns` and the native `Resolver`, with the checks and errors of
`src/runtime/dns_jsc/dns.rs`. A lookup and the queries for A and AAAA records go to the C library. The other
records need a DNS server, which a page can't reach over UDP: such a query fails with `ECONNREFUSED`, as it does on a
machine whose servers don't answer.

`crates/bunwasm-net/src/address.rs` answers with the C library's `getaddrinfo`, which reads
`/etc/hosts` and asks the servers of `/etc/resolv.conf`. Errors become Node's `ENOTFOUND` and the like with
`syscall: "getaddrinfo"` and the host's name.

| Paths | Class | Provenance |
| --- | --- | --- |
| `crates/bunwasm-runtime/src/js/dns.ts` | Host feature | Original `Bun.dns` and resolver; no copied resolver |
| `crates/bunwasm-net/src/address.rs` | Host feature | Original use of `getaddrinfo` |

`scripts/dns-lookup.test.ts` covers them under Bun's modules, `crates/bunwasm-net/src/tests.rs` the lookup, and the
`dns-lookup` fixture both.

[Ledger scope and pinned revisions](scope.md).
