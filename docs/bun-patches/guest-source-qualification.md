# Guest input verification

Class **Host feature**. Original adapter. No upstream source is copied.

[Guest build receipts](../guest-build-receipts.md) identify each executable by its prepared bytes and the inputs seen before and after compilation. The build refuses dirty or mismatched sources. `scripts/ci-browser-program.ts` compares all three programs against the same source revision and verifies their preparation receipts.
