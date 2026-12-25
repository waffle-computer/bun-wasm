# Foreign lockfile migration

The installer imports `package-lock.json`, `yarn.lock` or `pnpm-lock.yaml` when
`bun.lock` is absent. `bun pm migrate` converts without extracting packages.
Imported and newly resolved locks use the same text writer. A migrated project
can immediately perform an unchanged frozen installation, including a foreign
lock passed directly to `install --frozen-lockfile --lockfile-only`.

Migration keeps logical aliases separate from resolved package names. pnpm
snapshot references retain their complete peer context during traversal. The
root and every declared workspace contribute their selected edges. Root
metadata omits the project version; member versions and dependency pins remain.
Registry URLs and integrity values stay attached to their selected packages.
Missing bin/platform/script metadata can come from the configured registry,
with the lock's existing checksum taking priority.

The code is Bun's own, `vendor/bun/src/install/migration/` in `bun-pm.wasm`, so a lockfile comes out as on Linux.

## What this port refuses

Bun keeps a password that stands in an address of a lockfile. This port doesn't:

- The user and password of an address of an archive or a registry are removed before a lockfile is written.
- An address with a query, a fragment, `:_auth` or `:_password` is refused, and so is a password in a `link:`. No lockfile is
  written, and the message doesn't repeat the address.
- A hash that is broken or of an unknown kind is refused. Bun clears it.

## Tests

`tests/browser/cases/install-migration` has two kinds of projects:

- `scenarios.ts` makes small ones: packages that need each other, workspaces, optional packages, other registries, broken
  lockfiles and addresses with passwords.
- `upstream/` has projects of Bun's own tests, `test/cli/install/migration/`, some of them reduced to what the case is about.
  `packages.json` has what their registry says about the packages.

The snapshots in `__snapshots__` were written by Bun 1.4.4 on Linux. After a change of Bun's version write them again with
that version:

```sh
cp -rL tests/browser/cases/install-migration /tmp/case && cd /tmp/case && rm -r __snapshots__ && bun test
```
