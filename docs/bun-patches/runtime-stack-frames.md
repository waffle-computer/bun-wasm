# Stack frame locations

Class **Host feature**. Original adapter. No upstream source is copied.

`bootstrap.js` uses source mappings to recover user locations and filters runtime frames. `inspect.js` parses browser stack text. `source_column.rs` finds the start of the callee on a stored source line and caches UTF-16 offsets for long lines. This avoids copying a whole minified bundle for each stack frame. Hot reload keeps its own source text and uses the equivalent JavaScript rule.

V8 counts the runtime's frames against `Error.stackTraceLimit` before they are left out. Errors from native calls and from `Buffer` are therefore captured with room for 16 more frames, and the text is cut to the program's limit. Node's `captureLargerStackTrace()` in `lib/internal/errors.js` is the model. The other argument checks of the runtime have few frames of their own and only lose the program's caller with a limit below about four. The fixture is `stack-runtime-frames-limit`.
