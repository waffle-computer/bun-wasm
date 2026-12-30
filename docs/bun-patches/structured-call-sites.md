# Stack call sites

Class **Host feature**. Original adapter. No upstream source is copied.

`stack_trace.ts` and `host_call_sites.ts` adapt the browser stack to the CallSite methods used by JavaScript packages. `stack_capability.ts` tests whether the browser supplies structured frames. On hosts with text stacks the adapter parses captured text on demand. `scripts/host-stack-capability.test.ts` exercises the contract in each browser.

Where the browser supplies structured frames, `getFileName()`, `getScriptNameOrSourceURL()`, `getLineNumber()`, `getColumnNumber()` and `toString()` answer from the program's own source, as Bun's call sites do. V8 alone would answer with a module's `blob:` address, no name at all for a `vm.Script`, and the position after the transpiler. The fixtures `stack-callsite-source` and `virtual-filenames` check this.

V8 ignores a `sourceURL` with white space or a quote in it, and Firefox cuts it there and at a NUL. `scriptAddress()` in `web/src/engine-host.js` therefore gives such a file or script name an encoded address, and `displayName` turns it back. Bun keeps the name as it is, because JavaScriptCore gets it as an argument. The fixtures are `stack-spaced-names` and `virtual-filenames`.
