# Web guest tests

The tests in `web/guest-tests/` start Bun through the old Node host and need built
programs. `scripts/test-web-guests.ts` checks the receipts of these programs first and then
runs one or more groups:

| Group | Cases | Needed files, each with its build receipt |
| --- | --- | --- |
| `quickjs` | memory growth with both buffer modes, slot table, Node compose | `dist/bun.wasm`, `dist/bun-tools.wasm` |
| `browser` | nine subprocess checks, Node compose | `dist/bun-browser.wasm`, `dist/bun-tools.wasm` |
| `jsc` | Node compose | `dist/bun-jsc.wasm`, `dist/bun-tools.wasm` |

```sh
source env.sh
bun scripts/test-web-guests.ts quickjs browser jsc
```

No job in CI runs them, because the Node host does not run on this kernel. The qualification
of a release still calls the script, so it stays until that has new checks. What the group
`browser` checked of module records, `require()` of ES modules and async context now runs in
the page, in `tests/browser/cases/`.
