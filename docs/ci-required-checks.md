# Required CI checks

`Code quality` is the final aggregate check. It waits for every build and test
job, including the three browsers of `Programs in a page`. The early formatting,
lint, type and source-test job is named `Source quality`.

The aggregate runs even when a dependency fails or is skipped. It requires the
unconditional jobs to succeed. `CI selection` says in its output `programs`
whether Bun's programs need their tests. Only when it says `false` may the jobs
that build and run them be skipped. Missing results, a missing selection, failures,
cancellations and unexpected skips fail the aggregate.

`scripts/ci-changes.ts` decides that from the files that a pull request changes.
Everything counts except documents, examples, the sites, and the tests that have
jobs of their own. A new folder counts until somebody adds it to that list. A
push to `main` always runs everything, because it can take the place of an
earlier push that still waited.

Draft runs fail the selection before expensive setup. Their skipped downstream
checks cannot supply a passing final aggregate. A ready run on the same commit
must finish its real selected jobs before `Code quality` passes.

Individual required checks remain required alongside the final aggregate. The
automated update reporter publishes `Code quality` from the aggregate result,
rather than the early job.

When adding a CI job, add it to the aggregate's `needs` and result policy.
`checks/quality-ci-result.json` owns regression coverage that verifies the
complete dependency list, selected skips and failure propagation.
