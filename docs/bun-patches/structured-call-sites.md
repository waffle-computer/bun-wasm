# Stack call sites

Class **Host feature**. Original adapter. No upstream source is copied.

`stack_trace.ts` and `host_call_sites.ts` adapt the browser stack to the CallSite methods used by JavaScript packages. `stack_capability.ts` tests whether the browser supplies structured frames. On hosts with text stacks the adapter parses captured text on demand. `scripts/host-stack-capability.test.ts` exercises the contract in each browser.

Where the browser supplies structured frames, `getFileName()`, `getScriptNameOrSourceURL()`, `getLineNumber()`, `getColumnNumber()` and `toString()` answer from the program's own source, as Bun's call sites do. V8 alone would answer with a module's `blob:` address, no name at all for a `vm.Script`, and the position after the transpiler. The fixtures `stack-callsite-source` and `virtual-filenames` check this.

For an error that the runtime makes, a program's formatter gets the function that the program called and then the program's own frames, as in Bun, where the first is one native frame. The runtime's frames inside of that function are taken out before `Error.stackTraceLimit` is applied. Firefox leaves out the called function too. The fixture is `stack-runtime-frames-limit`.

V8 ignores a `sourceURL` with white space or a quote in it, and Firefox cuts it there and at a NUL. `scriptAddress()` in `web/src/engine-host.js` therefore gives such a file or script name an encoded address, and `displayName` turns it back. Bun keeps the name as it is, because JavaScriptCore gets it as an argument. The fixtures are `stack-spaced-names` and `virtual-filenames`.
