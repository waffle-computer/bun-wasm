# Firefox's InternalError

Class **Host feature**. Original adapter. No upstream source is copied.

Firefox throws an `InternalError` when the stack is full, when a string would be too long, and in a few other cases where JavaScriptCore throws a `RangeError`. Bun has no `InternalError`, and programs look for the `RangeError`. `stack_trace.ts` puts `RangeError.prototype` behind the prototype of Firefox's error, gives it that name and constructor, and removes the global. The message stays Firefox's. `Bun.inspect()` turns it into Bun's message, as it does with V8's. The fixtures `stack-overflow`, `parser-deep` and `inspect-colors-and-custom` check this.
