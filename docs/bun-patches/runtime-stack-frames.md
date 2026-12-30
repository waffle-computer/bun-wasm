# Stack frame locations

Class **Host feature**. Original adapter. No upstream source is copied.

`bootstrap.js` uses source mappings to recover user locations and filters runtime frames. `inspect.js` parses browser stack text. `source_column.rs` finds the start of the callee on a stored source line and caches UTF-16 offsets for long lines. This avoids copying a whole minified bundle for each stack frame. Hot reload keeps its own source text and uses the equivalent JavaScript rule.

V8 and Firefox count the runtime's frames against `Error.stackTraceLimit` before they are left out. Errors from native calls and from `Buffer` are therefore captured with room for 16 more frames, and the text is cut to the program's limit. Node's `captureLargerStackTrace()` in `lib/internal/errors.js` is the model. The other argument checks of the runtime have few frames of their own and only lose the program's caller with a limit below about four. The fixture is `stack-runtime-frames-limit`.

`Error.prepareStackTrace` is V8's. Firefox gives each error its text through an accessor of `Error.prototype`, which `stack_trace.ts` replaces with one that gives Bun's text, or what the program's own `Error.prepareStackTrace` makes. Four rules in `inspect.js` turn Firefox's frames into Bun's:

- A name that Firefox made up from the place of a function, such as `outer/<`, prints as `<anonymous>`.
- A construction's column moves from `new` to the name after it. `source_column.rs` has the same rule.
- Frames of an earlier turn end the trace, except those of functions that await the one that failed, which are marked with `async`. Firefox tells only the first of them.
- The runtime's own frames are left out by the name of the file that their address stands for.

Safari writes the text into each error by itself. It gives no file or line for evaluated code, which every CommonJS module is, so its own text stays in `error.stack` and the runtime can't always tell its own frames from the program's. A printed error leaves out the frames that have neither a name nor a file, and those outside the last frame of a module or of a CommonJS module's top level.

Bun marks a function that awaits the one below it with `async`, and `formatCallSite` does so in Chromium. The fixture is `stack-async-caller`.
