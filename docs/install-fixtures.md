# Installer cases

`tests/browser/cases/install-*` run `bun install` and its relatives in a page, on the whole system: the test, the registry
and the installer are programs beside each other. Nothing asks the internet.

| Case | What it covers |
| --- | --- |
| `install-packages` | A small project from a shell: add, list, reinstall, remove. |
| `install-basics` | Aliases, dev, optional and peer dependencies, hoisting, offline reinstalls, exact lockfiles, archives that try to leave their folder. |
| `install-commands` | `bun run`, `bun x`, package binaries and the cache. |
| `install-options`, `install-overrides`, `install-update`, `install-catalogs` | The options of these names, the lockfile and the manifest after them. |
| `install-metadata`, `install-tarballs` | How many downloads are open at once, archives by their address, broken archives. |
| `install-security` | No password or token is printed, written or sent to another server. |
| `install-migration` | Lockfiles of npm, pnpm and Yarn, see [Foreign lockfile migration](lockfile-migration.md). |
| `install-conformance` | The larger projects: workspaces, frozen lockfiles, WebAssembly editions of packages. |

Each is an ordinary `bun test` file, so the real Bun can run it too. That shows whether a wrong case is a fault of the
port or of the test:

```sh
cp -rL tests/browser/cases/install-update /tmp/case && cd /tmp/case && bun test
```

The real Bun fails where this port differs on purpose. It keeps passwords of addresses, and it has no WebAssembly
editions of packages.

`tests/install/registry.ts` is the registry. It makes its archives in memory. `tests/install/command.ts` starts Bun in the
folder of a test. The cases reach both through links.

Run one with [the page runner](engine-browser.md#tests):

```sh
bun tests/browser/run.ts --programs dist/programs install-update
```
