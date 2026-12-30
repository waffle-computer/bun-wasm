# Stack limits

The browser owns the JavaScript call stack. Recursion depth varies by browser and by the size of each frame. A stack overflow usually throws `RangeError`. Firefox can throw `InternalError`. See [browser differences](../tests/browser/differences.ts) for the affected tests.

The Wasm linker reserves 8 MiB of linear memory for the guest stack. Bun's parser uses it during compilation. That reservation cannot increase the number of nested JavaScript calls a Worker can make. A Wasm trap can end the command before its JavaScript catches an error.

The [parser reentry fixture](../tests/fixtures/parser-reentry/index.ts) compiles callbacks and assignment chains again after an overflow. [Frame storage](../tests/fixtures/stack-frame-storage/index.ts) checks captured locals, large functions and recovery from recursion.
