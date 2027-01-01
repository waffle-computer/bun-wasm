# Modules from `data:` URLs

Class **Host feature**, **original adapter**. No Bun implementation is copied. An address is taken apart and decoded by upstream's `src/resolver/data_url.rs`, unchanged. The behavior reference is Bun 1.4.5 on Linux, as its program and `src/runtime/jsc_hooks.rs` and `src/bundler/transpiler.rs` show it.

`crates/bunwasm-runtime/src/data_url.rs` is the only place that reads such an address. The module loader asks it for the bytes of a module, where it otherwise reads a file. `import`, `import()`, `require()`, `--import`, `--require` and `--preload` all end there. A worker that starts from an address gets its code from there too.

- **How the text is read.** As in Bun, the MIME type has no say. Bun looks at the address as if it were a path: what follows the last dot after the last `/` is its extension. Without a dot the text is JavaScript, TypeScript or JSX. `.json`, `.toml` and the others are data.
- **An extension that Bun doesn't know.** `import "data:text/javascript,console.log(1)"` has the extension `log(1)`. Bun then takes the address for a file that isn't a module: its default export is the address, and the code doesn't run. It is the same here. `require()` and workers run such code in both, and so does an import with base64, with `%2E` for the dot or with the attribute `type: "js"`.
- **Import attributes.** `type` chooses the loader for an address: `js`, `jsx`, `ts`, `tsx`, `json`, `jsonc`, `json5`, `toml`, `yaml`, `text` and `file`. Of a file, only `type: "text"` changes how it is read, as before. A module whose import chose the loader has a name of its own inside the runtime (`import_requests.rs`), so the same address can also be code.
- **Imports from inside.** A package or a relative name is looked up from the program's current folder, as in Bun. In Bun that is so for static imports; here `import()` and `require()` do the same.
- **`require()` of an ES module.** The bundler that turns one into CommonJS reads every address as plain JavaScript. The runtime takes types and JSX out first when it has to.
- **Names.** Stacks show the address. `import.meta` names a file of the root folder, as in Bun. A browser's own stack also has `data:` URLs of this host, so `engine-host.js` evaluates CommonJS code from an address under a name that it can turn back. An ES module gets a blob address without its name, because Chromium and WebKit load no URL of more than 2 MiB.

The fixtures `import-data-url`, `data-url-stack` and `preload-data-url` have the output of Bun 1.4.5 as their expectation. Rust tests are in `data_url.rs` and `import_requests.rs`.

[Ledger scope and pinned revisions](scope.md).
