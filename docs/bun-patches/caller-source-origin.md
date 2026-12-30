## Caller source origin

The original adapter in `caller_origin.ts` reads structured filenames when the browser offers them. Otherwise it parses the captured stack as text. The tests cover generated functions, encoded URLs, lexical bindings and missing positions.
