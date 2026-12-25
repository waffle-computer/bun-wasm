## Descriptor kinds and storage modes

Class **Host feature**, original adapters.

Descriptors have the kind that `fstat` reports: pipes, sockets, terminals, files and directories differ, also
after `dup` and in a child. Nothing guesses.

The pages choose `fast`, `safe` or `memory` storage ([storage modes](../storage-modes.md)). They keep the
names of their workspaces, show why a start failed, and never change the store by themselves.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [Descriptor kinds and storage modes](#descriptor-kinds-and-storage-modes) | Host feature | Original use of `fstat`, and what the pages do at a start |

[Ledger scope and pinned revisions](scope.md).
