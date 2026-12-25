# Shared CI build caches

Heavy build archives are written only by `push` runs on `refs/heads/main`.
Pull requests restore them and run every selected build and check, including when
no compatible archive exists. A pull request never saves a cold full build.

This covers native source checkouts, the native quality checkpoint, native Cargo
targets and JavaScriptCore's libraries. Restore keys, input hashes, build commands
and required checks keep their existing guards. Validated main checkpoints can still
be saved before a later unrelated failure. Exact build-archive hits are not saved
again.

`Native quality checkpoint` and `Bun's programs` each restore the native Cargo target.
The first saves it as `native-v4` after its quality gates, the second as
`native-cargo-v2` after the programs are built and verified. The fallback to
`native-v4` runs only when nothing of v2 was restored, so it can't lie over a v2 hit.
`Bun's programs` also restores and saves the [Yarr inputs and WebKit support libraries](bun-patches/webkit-platform-hunks.md).

`Bun's programs` hands the programs with their receipts to the three browser jobs as a
one-day run artifact, not as a cache. `scripts/ci-browser-program.ts` checks them before
the upload and again after the download.

GitHub restricts a pull request's merge-ref cache to that pull request. Copies
stored there consume the repository's cache allowance but cannot warm other PRs.
Main archives can be restored by every PR. Large merge-ref copies can evict main
and turn an ordinary change into a full native rebuild.

Compiler objects use a separate 512 MiB disk cache. Its restore captures immutable
object paths and sizes; a main run publishes a new snapshot only when compilation
adds or replaces objects. Access-time changes and evictions alone do not create
archives. Each saved key includes the inventory fingerprint and run generation,
so cycling back to an older inventory cannot freeze the latest-prefix restore.
Compatible dependency and job prefixes remain available, including the existing
v2 seeds during migration. Archive matches and compiler hit rates are logged
separately.

After publication, cache cleanup verifies that the new key is visible, then keeps
it and the newest other v3 main snapshot for that OS, architecture and job. It
deletes only older recognized v3 compiler-object IDs. Existing v2 seeds remain
available to in-flight workflows using the old policy; GitHub's normal eviction
removes them after they stop being used. The
cache-using jobs grant the workflow token Actions write access for this main-only
step; owner credentials are unchanged. A failed cleanup warns and preserves the
remaining entries. Build results and blocking checks are unaffected. Oversized
snapshots retain the existing 603,979,776-byte refusal budget.

## Verify the policy

The Quality owner discovers `scripts/ci-cache-policy.test.ts`. It parses the actual
workflow, resolves saved primary-key references, rejects automatic heavy saves,
and checks cold-main, cold-PR, feature-push and cancellation cases. Existing CI
controls retain producer readiness, exact/prefix restore behavior and blocking
gates.

Policy tests do not prove remote hits. After landing, inspect the next two real PR
runs for cache keys, hit or compatible restore messages, and save-step skips.
Record each run's source commit and job ID. Measure cache usage against the
10 GiB allowance. Do not infer a workflow speedup from one cached job.

Old in-flight workflows retain their old save conditions. Inventory those writers
without cancelling running jobs. Cache cleanup uses reviewed exact IDs,
with key, ref and size recorded before deletion. Preserve main archives, active
compiled warm caches and unrelated cache categories. Recheck the inventory after
deletions because old workflows may replenish PR copies.
