## 0046 A security scan of what a page adds

File `0046-wasm-scan-the-packages-that-a-page-adds.patch`. Class **WASI port**. Upstream
`src/install/PackageManager/security_scanner.rs` and `install_with_manager.rs` at Bun revision
`a7733435cf40429e3b35c36072769df2052b80f1`.

Bun shows a security scanner the packages of `bun.lock`. A page also installs packages that `bun.lock` doesn't name
([0044](0044-page-lockfile.md)), which the scanner has to see before they get into `node_modules`.

### Local changes

- `PackageManager/page_lockfile.rs`: `scan` runs the scanner for the packages that only the page's copy has, and for what
  those depend on. It does so after the copy is made and before anything is placed. Without such packages nothing is
  started. After a command that names its packages, like `bun add helper`, it leaves out those of
  `node_modules/.bun-wasm.lock`, as upstream leaves out what the install before has scanned.
- `PackageManager/security_scanner.rs`: `perform_security_scan_of`, for given packages. Whether a command scans all
  packages is a function of its own.
- `PackageManager/install_with_manager.rs`: what follows from the answer of a scanner is a function of its own.

### Why a second run

No lockfile has all packages at once: the copy has `esbuild-wasm` in place of `esbuild`. The first scan stays where
upstream has it, so that it prints and refuses what it does on Linux, and can install the scanner itself before packages
get other numbers in the copy.

`tests/browser/cases/install-scanned-builds` has a scanner that refuses only an added package.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [0046](#0046-a-security-scan-of-what-a-page-adds) | WASI port | Show a security scanner the packages that only a page installs. |

[Ledger scope and pinned revisions](scope.md).
