## Lockfile migration fixtures

Class **Host feature**. Copies from Bun at `a7733435cf40429e3b35c36072769df2052b80f1` in
`tests/browser/cases/install-migration`:

- `upstream/` has projects of `test/cli/install/migration/`: `npm-arborist/dep-installed-without-bin-link` (`npm`),
  `npm-arborist/workspaces-conflicting-versions-virtual` (`npm-workspace-nested`), `yarn/yarn-lock-mkdirp` (`classic*`),
  `yarn/yarn-stuff` (`git`, `http-tarball`), `pnpm/basic` (`pnpm`), `pnpm/v9-alias-in-optional-dependencies` (`pnpm-alias`),
  `pnpm/v9-reference-shapes` (`pnpm-scoped-alias`), `pnpm/v9-peer-range-dedupe` (`pnpm-peer-context`),
  `pnpm/v9-importer-peers` (`pnpm-workspace*`), `yarn-berry/basic` (`berry`) and `yarn-berry/workspaces` (`berry-workspace`).
  Reduced to one subject: `classic-sha1` lacks the `integrity` line, `classic-workspace-only` has its dependency in a member,
  `git` and `http-tarball` have that one dependency, `pnpm-scoped-alias` and `pnpm-workspace-only` lack the unrelated ones.
  `pnpm-empty`, `pnpm-snapshot-edges` and `pnpm-multiple-contexts` are written here in the format of pnpm 9.
- `packages.json` has fields of `test/cli/install/registry/packages/*/package.json` and `test/cli/install/migration/yarn/npm-metadata.json`.
- `archives/abbrev-{1.0.4,1.1.0,1.1.1}.tgz` are the unchanged releases from `https://registry.npmjs.org/abbrev/-/`, with their
  license. `npm-workspace-nested` installs them, so that no test asks a public registry. Its lockfile has their hashes.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [Lockfile migration fixtures](#lockfile-migration-fixtures) | Host feature | Projects of Bun's own migration tests, some reduced, with the metadata and archives that they need. |

[Ledger scope and pinned revisions](scope.md).
