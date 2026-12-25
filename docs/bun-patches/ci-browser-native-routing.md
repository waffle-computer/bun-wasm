## Which jobs a change runs

`scripts/ci-changes.ts` is original bun-wasm host tooling, with no adapted upstream
implementation or upstream revision. It says whether a pull request can change what Bun's
programs do, see [Required CI checks](../ci-required-checks.md).

The native jobs share pinned setup and optional Cargo seeds through composite actions. Seed
preparation synchronizes upstream sources and codegen itself, and fetches the pinned Rust
standard-library dependencies. Seeds grant no check credit. Cache writers remain main-only.
Composite run steps explicitly retain the workflow's restricted shell. Their metadata test
requires a shell.

## Classification

| Source | Class | Reason |
| --- | --- | --- |
| `scripts/ci-changes.ts`, `.github/actions/native-*/action.yml` | Host feature | Original CI selection and shared setup. |

[Ledger scope and pinned revisions](scope.md).
