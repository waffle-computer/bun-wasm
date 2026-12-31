## node:cluster

Upstream: Bun `src/js/internal/cluster/primary.ts` and `Worker.ts` (the latter as it is, through the builtin loader), revision `a7733435cf40429e3b35c36072769df2052b80f1`.

`node_cluster.ts` is the module as a primary sees it: `isPrimary`, `settings`, `setupPrimary`, `workers`, `disconnect` and
the scheduling policies. `fork` throws, because a worker shares its primary's listening socket and a process here cannot
hand one to another.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/node_cluster.ts`](#nodecluster) | Port | Bun's primary, whose fork says that it cannot work. |

[Ledger scope and pinned revisions](scope.md).
