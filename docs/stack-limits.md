# Stack limits

The browser owns the JavaScript call stack. Recursion depth varies by browser and by the size of each frame. A stack overflow throws a `RangeError`, as in Bun. Firefox has an `InternalError` for it, which the runtime turns into a `RangeError` with Firefox's message, "too much recursion". See [browser differences](../tests/browser/differences.ts) for the tests that end the page in Safari.

The Wasm linker reserves 8 MiB of linear memory for the guest stack. Bun's parser uses it during compilation. That reservation cannot increase the number of nested JavaScript calls a Worker can make. A Wasm trap can end the command before its JavaScript catches an error.

The [parser reentry fixture](../tests/fixtures/parser-reentry/index.ts) compiles callbacks and assignment chains again after an overflow. [Frame storage](../tests/fixtures/stack-frame-storage/index.ts) checks captured locals, large functions and recovery from recursion.
