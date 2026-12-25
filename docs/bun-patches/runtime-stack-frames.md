# Stack frame locations

Class **Host feature**. Original adapter. No upstream source is copied.

`bootstrap.js` uses source mappings to recover user locations and filters runtime frames. `inspect.js` parses browser stack text. `source_column.rs` finds the start of the callee on a stored source line and caches UTF-16 offsets for long lines. This avoids copying a whole minified bundle for each stack frame. Hot reload keeps its own source text and uses the equivalent JavaScript rule.
